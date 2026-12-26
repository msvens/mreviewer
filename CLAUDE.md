# mreviewer — development instructions

These instructions are for building this repo. The runtime reviewer persona lives in
`agent/persona.md`. Never mix the two.

## What this is

A local PR review agent built on Claude Code. Design and checklist: `docs/runbook.md`, which links
to the full runbook. Follow the phases in order; each ends with a gate.

## Hard rules (from the design)

- **Review, never change.** The runtime agent never edits, commits to or pushes target repos.
- **Engine is public, instance is private.** No user-specific data (repo names, conventions,
  tokens, paths under a real home dir) in this repo. Examples go in `templates/`.
- **Agent writes only to `$MREVIEWER_HOME/state/`.** Changes to `config/` are proposals that a
  human approves (CLI or UI).
- **Files are the source of truth.** No database. Queue and lock live in `state/` so the CLI, the
  launchd scheduler and the UI all see the same state.
- **Use the user's repos in place.** No clones. PR heads go in detached worktrees
  (`git fetch origin pull/N/head` → `git worktree add --detach … FETCH_HEAD`), removed afterwards.
- **No quota of findings.** "Looks good, here is what I checked" is a valid review.

## Tech

- TypeScript throughout (`core`, `cli`, `ui`). SvelteKit for the UI, which imports `core` directly.
- The CLI calls `core` directly, not the UI's HTTP API.
- All GitHub access is in `core`, with the reviewer's fine-grained PAT from the Keychain. Before a
  run, `core` prefetches the PR data into the run directory; the agent gets no token and no `gh`
  (Go programs cannot verify TLS inside the macOS sandbox).

## Agent isolation (resolved in phase 0)

`core` starts the agent as `claude -p --restricted` (`core/src/agent/launch.ts`). Verified with
real runs on Claude Code 2.1.318:

- `--restricted` ignores user, project and local settings, every `CLAUDE.md` (this file and
  `~/.claude/CLAUDE.md` included) and ambient MCP servers. The run sees only:
  - the per-run `--settings` file built by `core/src/agent/settings.ts`;
  - `agent/` loaded as a plugin (`--plugin-dir`), so the skills are `/mreviewer:review-pr` etc.;
  - the persona file (`--append-system-prompt-file`): `agent/persona.md` plus the instance's
    approved `config/` knowledge.
- `--add-dir` is never used: it would load `.claude/skills` from a PR's worktree. File access goes
  through `permissions.additionalDirectories` instead.
- The run directory is `$MREVIEWER_HOME/state/run/<id>/`, outside this repo.
- `core` strips `ANTHROPIC_*` from the agent's environment (an API key beats the subscription in
  `-p` mode) and stops any run whose init event reports an API key.

Shell commands follow `agent/permissions.json`: read-only git and read-only text utilities
(`cat`, `head`, `sed -n`, `grep`, `cd`, …; not `find`), chains and pipes allowed; anything else denied, including a
whole chain if any part is. Claude Code refuses `cd` followed by git or by an output redirect, and shell variables. Large
output spills to a file under `~/.claude/projects/`, which the agent cannot read (`~/.claude` is a
secret path), so the skill asks for small outputs.

`pnpm test:integration` (`core/__tests__/lockdown.integration.test.ts`) is the proof. Rerun it
after changing the agent's settings, permissions, flags or environment, and after Claude Code
upgrades.

## Checks on the PR head (phase 1, item B)

`core` runs install, typecheck, lint and tests itself, before the agent starts
(`core/src/checks/`), under Anthropic's sandbox runtime (`@anthropic-ai/sandbox-runtime`, the same
Seatbelt engine as Claude Code; pinned version). The agent only reads `checks.json` and the logs.

- Only when the repo has `run_checks: true` and the PR author is in `trusted_authors` (default:
  the repo owner). Everyone else gets a static review.
- Writes: the worktree, `state/cache/<toolchain>/` and the run's `checks/tmp` only. Reads: all but
  the secret paths. Network: the install step reaches the toolchain's registries; checks get none
  (`allow_localhost` per repo for local test databases).
- Each package manager is an adapter in `core/src/checks/toolchains/`. A `prefetch` step runs on
  the host and must only download (Go: `go mod download` with `GOTOOLCHAIN=local`), because Go
  cannot verify TLS inside the sandbox.
- Tracked files the checks modify are restored before the agent runs.
- The sandbox proxy runs in core's process: spawn sandboxed commands asynchronously, never with
  `spawnSync`, or their network requests hang.

`core/__tests__/checks.lockdown.integration.test.ts` is the proof for this layer.

## Posting (phase 1, item C)

`core` posts drafts (`core/src/post/`); the agent never does. A posted review is a Comment review
(a PAT cannot approve or request changes on its own PRs) on the commit the draft reviewed:

- The body is `review.post_prefix` plus the whole draft, so every finding is in it. Findings on
  lines in the PR diff also get an inline comment, findings elsewhere in a changed file a
  file-level comment; findings on unchanged files stay in the body only.
- `mreviewer post <draft | owner/repo#N>` previews and asks first. Posting is refused when the PR
  has new commits since the review (`--allow-stale`) or the draft was posted before (`--force`);
  `<draft>.posted.json` records each post.
- `auto_post` (global in `review:`, overridable per repo; default false) lets `mreviewer review`
  post straight away, only after a clean run and only for PRs by `trusted_authors`. A failed post
  never fails the review; the draft stays for `mreviewer post`.
- Drafts are parsed from the review-pr skill's format: keep the skill's step 7 and
  `core/src/post/draft.ts` in step.

## Bootstrap (phase 2, item A)

`mreviewer bootstrap` (`core/src/bootstrap/`) gathers what the bootstrap skill will read, in core and
under the run lock, into `state/run/<id>/bootstrap/`. It changes nothing else.

- `inventory.json`: every git checkout under `projects_root` (no deeper than 4 levels; not hidden
  folders, dependency folders or nested repos) with remote, default branch, stack and notable
  versions from the root manifests, last commit, and your share of commits in the window. Facts
  only: classifying repos (active, maintained, stale) is the agent's job.
- `history/<owner>-<repo>/` for repos you own (origin owner = the token's login):
  `fix-commits.json` from local git (fix and revert commits on the default branch's first-parent
  line, each linked to the merged PR it followed within 14 days, with the files both touched;
  merge commits are read by their PR title) and `review-feedback.json` from GitHub (your inline
  comments, review bodies and PR comments). A failure in one repo is recorded in `history.json`
  and the rest carry on.
- mreviewer posts as you, so its own reviews (body starts with `review.post_prefix`) are dropped
  from the feedback: it must never learn from itself. Other bots posting as you are only flagged
  (`automated`, a heuristic in `looksAutomated`), for the agent to weigh.
- The window is 12 months (`--months`), so old conventions (Svelte 4 stores) don't dominate.
- The bootstrap agent gets `projects_root` as a read-only directory (`readDirs`). For read-only
  directories, settings deny `.env`, `.env.*`, `*.pem` and `*.key` at any depth, in the sandbox and
  in the file tools; the lockdown test covers both.
- Claude Code's sandbox makes every `additionalDirectories` entry writable to shell commands unless
  `sandbox.filesystem.denyWrite` lists it. Any directory added there that must stay read-only
  (`config/`, `readDirs`) goes in `denyWrite` too; the lockdown test caught this.

## Bootstrap skill and proposals (phase 2, item B)

`mreviewer bootstrap --stack <stack>` (`core/src/bootstrap/run.ts`) gathers as above (history for
that stack's repos only), then runs the `bootstrap` skill under the same run lock, with
`bootstrap.max_turns` / `timeout_minutes` (default 200 / 60) and `bootstrap.model` (default
`review.model`). One run per stack keeps the agent's context on one set of repos.

- The agent writes a proposal to `state/proposals/bootstrap-<stack>-<run id>/`: `notes.md` and files
  under `config/` mirroring the config directory. `core/src/proposals.ts` validates it into
  `proposal.json`: only `conventions/*.md`, `feedback-rules.md` and `repos.yaml` count; anything
  else is listed as ignored and never applied.
- `repos.yaml` entries may set only `name`, `path`, `stack`, `role`, `authority`
  (`proposedRepoSchema`). Never `run_checks`, `trusted_authors` or `auto_post`: those decide
  whether PR code runs and reviews post unattended, so only the user sets them.
- Files replace their `config/` counterpart whole (the skill writes complete revised versions);
  `repos.yaml` merges into `config.yaml` through the yaml Document API, keeping comments and keys
  the proposal doesn't own. Approval plans every file first and validates the merged
  `config.yaml`; if anything fails, nothing is written. Writes are atomic.
- `mreviewer proposals [list] | show <id> | approve <id> [file…] | reject <id>`; ids match by unique
  prefix. Approval is the only way anything reaches `config/`.
- A run's persona gets `conventions/general.md` plus `conventions/<stack>.md` for its stack only
  (the reviewed repo's `stack` in config.yaml, or the stack being bootstrapped), never other
  stacks' files.
- The skill proposes few, lasting rules: cross-repo conventions and patterns the code shows but
  docs don't state. Rules one repo's own `CLAUDE.md` already states stay out, since reviews read
  that file anyway. The rules live only in the user's instance and are revised by later runs.
- The skill's file formats (conventions with Evidence / Agree / Confidence lines, `repos.yaml`
  keys) are what `proposals.ts` validates: keep `agent/skills/bootstrap/SKILL.md` step 5 and
  `proposedRepoSchema` in step.
- Conflicts: where repos disagree, the skill lists both sides under "## Conflicts (decide)"; reviews
  flag neither side. The user resolves one in the UI (`core/src/conflicts.ts`, text handling in
  `conventions-md.ts`) into a dated rule under "## Decided" (or "either is fine"). The skill keeps
  "## Decided" verbatim, and approving a proposal carries over any decision it dropped and removes
  conflicts already decided (`carryDecisions`), so an older proposal never undoes a decision.

## Poll and queue (phase 3, item A)

`mreviewer poll` (`core/src/poll/`) is what the scheduler runs. Polls never overlap
(`state/poll.lock`); each review takes the run lock as usual.

- Queue: open, non-draft PRs of configured repos (`paused` repos skipped; bots only with
  `review_bots`). One file per PR in `state/queue/`; a new head replaces the item and restarts its
  `settle_minutes`, measured from when poll first saw the head. PRs that close, go back to draft
  or leave config.yaml are dropped; a GitHub error leaves that repo's queue alone.
- `state/reviewed.json`: the last head reviewed per PR, keyed by lower-case ref. Every clean
  review records itself there (`reviewPr`, so reviews by hand count too); writes re-read and merge
  one entry. Poll records heads that failed `MAX_ATTEMPTS` (3) times.
- Draining: up to `max_reviews_per_poll`, outside `quiet_hours`, unless `state/poll.json` has a
  `pausedUntil`. A failure retries with doubling backoff (30 min first). A usage limit (429 or
  "usage limit" text, with the reset time when given) pauses the queue without counting an
  attempt. A run lock held by a review by hand stops draining until the next poll.
- Notifications (`notify: macos`, through osascript with arguments, never script text): draft
  ready, posted, failed, usage limit, and the token expiring within 14 days (once a day).

## launchd scheduler (phase 3, item B)

`mreviewer scheduler install | uninstall | status` (`core/src/scheduler/launchd.ts`) manages the
LaunchAgent `~/Library/LaunchAgents/mreviewer.poll.plist`, used when config.yaml has
`scheduler: launchd`.

- The job runs `node <engine>/cli/src/main.ts poll` at login and every `poll_interval_minutes`,
  with `MREVIEWER_HOME` set and stdout/stderr to `state/logs/poll.log`. launchd never starts a
  second copy while one runs; `state/poll.lock` covers manual polls.
- launchd's PATH is minimal, so install writes one: node's directory and those of `claude`, `gh`
  and `git` as found at install time, then the system default. Paths are absolute (nvm): after a
  node upgrade `status` reports the missing program; run `install` again.
- launchd stops the job with SIGTERM (logout, shutdown, uninstall). `cli/src/main.ts` turns
  SIGTERM and SIGINT into an abort signal: the review in flight stops `claude`, removes its
  worktree and stays queued without using an attempt.
- Tests use a fake `launchctl`; only the user installs the real job.

## Web UI (phase 3, item C)

`ui/` is a SvelteKit app (adapter-node, runes, Tailwind 4, svelte-hero-icons) that imports
`core` on the server. Look and components follow mphotos-svelte (class-based dark mode set
before first paint, sticky navbar, Button with explicit class maps); the server setup follows cv.

- Always on: `mreviewer ui install` adds the LaunchAgent `mreviewer.ui` (KeepAlive) running
  `mreviewer ui --no-open --port 4319`, logging to `state/logs/ui.log`. `ui uninstall | status`.
  Rebuild (`pnpm ui:build`) after pulling UI changes; launchd restarts it on `ui install`.
- Foreground: `mreviewer ui [--port] [--no-open]`. Dev: `pnpm dev` on 4320 (4319 is the service),
  printing its sign-in link.
- Access token: one per instance, in `state/ui-token` (mode 600, `core/src/ui-token.ts`), shared
  by the service, `mreviewer ui` and `pnpm dev`. `mreviewer ui link` prints the sign-in link;
  the cookie lasts a year and is per host, so one sign-in covers every port.
  `mreviewer ui rotate-token` signs every browser out. Tests never create it (the dev-token
  plugin skips Vitest).
- Security (`ui/src/lib/server/security.ts`, applied in `hooks.server.ts`): only loopback `Host`
  headers (no DNS rebinding); the URL token is swapped for an httpOnly, SameSite=Strict cookie
  and stripped from the address; anything but GET/HEAD needs the page's own `Origin`. Responses
  are `no-store` and not frameable.
- Drafts, notes and conventions contain text from PRs and from the agent. Render markdown only
  through `Markdown.svelte` (`ui/src/lib/markdown.ts`): raw HTML shown as text, links only
  http(s)/#anchors, images never loaded. Its single `{@html}` is the only one allowed.
- Review now (`core/src/runs.ts`): `startReview` runs `mreviewer review <ref> --run-id <id>` as a
  detached process (it survives a UI restart), with its output in `state/run/<id>/cli.log` and
  `launch.json` recording the pid. The run page polls `readRun`, which turns `stream.jsonl` into
  text-only events from a byte offset. Stop sends SIGTERM only while that pid holds the run lock.
  `currentRun` shows any run in progress, including poll's.
- Core is bundled into `ui/build/`, so engine paths come from `findEngineRoot` (walks up to the
  checkout), never from a fixed depth below the source file.
- Pages: overview (running now, scheduler, last poll, queue with review now and retry, a
  review-a-PR form, recent runs, repos with pause and resume), runs (list and live view with
  stop), drafts (rendered or source, edit while unposted, preview the GitHub review, post),
  proposals (notes, per-file diffs, approve per file or all, reject), conventions (open
  conflicts to decide, then the approved files). Drafts also offer "Review again". All writes go through core (`setRepoPaused` edits
  config.yaml keeping comments), except saving an edited draft, which must still parse.
- Tests: `ui/` runs its own Vitest (jsdom for `*.svelte.test.ts`, node for the rest); the root
  `pnpm test` and `pnpm typecheck` (svelte-check) include it.

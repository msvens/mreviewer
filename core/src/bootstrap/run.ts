import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchAgent, type RunOutcome } from '../agent/launch.ts';
import { readToken } from '../agent/token.ts';
import { loadConfig } from '../config.ts';
import { ghGitHub } from '../github.ts';
import { type InstancePaths, instancePaths, resolveHome } from '../home.ts';
import { acquireRunLock } from '../lock.ts';
import { collectProposal, type Proposal } from '../proposals.ts';
import { type GatherOptions, type GatherResult, gather } from './gather.ts';
import type { RepoInventory } from './inventory.ts';

export interface BootstrapOptions extends GatherOptions {
	stack: string;
	/** Overrides bootstrap.model (default: review.model). */
	model?: string;
	/** Test seams. */
	claudeBin?: string;
	env?: NodeJS.ProcessEnv;
	signal?: AbortSignal;
}

export interface BootstrapResult {
	stack: string;
	model: string;
	gathered: GatherResult;
	/** The stack's repos you own, which the agent was pointed at. */
	repos: RepoInventory[];
	proposalDir: string;
	/** Undefined when the agent proposed nothing. */
	proposal: Proposal | undefined;
	outcome: RunOutcome;
	recordPath: string;
}

export class BootstrapError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'BootstrapError';
	}
}

/** Stacks found in the repos you own, most common first. */
export function ownedStacks(repos: RepoInventory[]): string[] {
	const counts = new Map<string, number>();
	for (const r of repos.filter((x) => x.owned))
		for (const s of r.stacks) counts.set(s, (counts.get(s) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s);
}

export interface BootstrapPromptInput {
	stack: string;
	gathered: GatherResult;
	repos: RepoInventory[];
	configDir: string;
	proposalDir: string;
	model: string;
	today: string;
}

/** The agent's prompt: invoke the skill and hand it everything core prepared. */
export function buildBootstrapPrompt(i: BootstrapPromptInput): string {
	return [
		`/mreviewer:bootstrap ${i.stack}`,
		'',
		`Stack: ${i.stack}`,
		`Projects root (read-only): ${i.gathered.root}`,
		`Repos of this stack: ${i.repos.map((r) => `${r.name} (${r.path})`).join(', ')}`,
		`Inventory: ${i.gathered.inventoryPath}`,
		`History summary: ${join(i.gathered.dir, 'history.json')}`,
		`History directory: ${join(i.gathered.dir, 'history')}`,
		`History since: ${i.gathered.since.slice(0, 10)}`,
		`Current config (read-only): ${i.configDir}`,
		`Proposal directory: ${i.proposalDir}`,
		`Today: ${i.today}`,
		`Model: ${i.model}`
	].join('\n');
}

/**
 * Bootstrap one stack: gather the inventory and this stack's history, then run the agent's
 * bootstrap skill with projects_root as a read-only directory. The agent writes a proposal to
 * state/proposals/; core validates it. Nothing reaches config/ until you approve it.
 */
export async function runBootstrap(opts: BootstrapOptions): Promise<BootstrapResult> {
	const { stack } = opts;
	if (!/^[\w.-]+$/.test(stack)) throw new BootstrapError(`Not a stack name: ${stack}`);
	const paths: InstancePaths = opts.paths ?? instancePaths(resolveHome());
	const config = await loadConfig(paths);
	const model = opts.model ?? config.bootstrap.model ?? config.review.model;

	await mkdir(paths.state.root, { recursive: true });
	const release = await acquireRunLock(paths.state.runLock, `bootstrap ${stack}`);
	try {
		const github = opts.github ?? ghGitHub(opts.token ?? (await readToken()));
		const gathered = await gather({ ...opts, paths, config, github, stack });
		const repos = gathered.repos.filter((r) => r.owned && r.stacks.includes(stack));
		if (repos.length === 0) {
			const known = ownedStacks(gathered.repos).join(', ') || 'none';
			throw new BootstrapError(`No repos of stack "${stack}" that you own (stacks: ${known})`);
		}

		const proposalId = `bootstrap-${stack}-${gathered.runId}`;
		const proposalDir = join(paths.state.proposals, proposalId);
		await mkdir(proposalDir, { recursive: true });
		const outcome = await launchAgent({
			prompt: buildBootstrapPrompt({
				stack,
				gathered,
				repos,
				configDir: paths.config.root,
				proposalDir,
				model,
				today: (opts.now ?? new Date()).toISOString().slice(0, 10)
			}),
			paths,
			runId: gathered.runId,
			model,
			stack,
			maxTurns: config.bootstrap.max_turns,
			timeoutMs: config.bootstrap.timeout_minutes * 60_000,
			// The agent reads your checkouts, never writes them; local secret files stay hidden.
			readDirs: [gathered.root],
			...(opts.claudeBin && { claudeBin: opts.claudeBin }),
			...(opts.env && { env: opts.env }),
			...(opts.signal && { signal: opts.signal })
		});
		const proposal = await collectProposal({
			dir: proposalDir,
			kind: 'bootstrap',
			subject: stack,
			runId: gathered.runId,
			...(opts.now && { now: opts.now })
		});

		const runsDir = join(paths.state.logs, 'runs');
		await mkdir(runsDir, { recursive: true });
		const recordPath = join(runsDir, `${gathered.runId}.json`);
		await writeFile(
			recordPath,
			`${JSON.stringify(
				{
					kind: 'bootstrap',
					stack,
					runId: gathered.runId,
					model,
					repos: repos.map((r) => r.name),
					proposal: proposal?.id,
					proposalFiles: proposal?.files.map((f) => f.path) ?? [],
					ignored: proposal?.ignored ?? [],
					exitCode: outcome.exitCode,
					timedOut: outcome.timedOut,
					refusedApiKey: outcome.refusedApiKey,
					subtype: outcome.result?.subtype,
					isError: outcome.result?.isError,
					numTurns: outcome.result?.numTurns,
					durationMs: outcome.result?.durationMs,
					permissionDenials: outcome.result?.permissionDenials.length ?? 0
				},
				null,
				'\t'
			)}\n`
		);
		// Raw material for tool proposals (phase 4), as for reviews: every refused call.
		const denials = outcome.result?.permissionDenials ?? [];
		if (denials.length > 0) {
			const time = new Date().toISOString();
			const lines = denials.map((d) =>
				JSON.stringify({
					time,
					runId: gathered.runId,
					ref: `bootstrap ${stack}`,
					tool: d.tool_name,
					input: d.tool_input
				})
			);
			await appendFile(join(paths.state.logs, 'denied.jsonl'), `${lines.join('\n')}\n`);
		}
		return { stack, model, gathered, repos, proposalDir, proposal, outcome, recordPath };
	} finally {
		await release();
	}
}

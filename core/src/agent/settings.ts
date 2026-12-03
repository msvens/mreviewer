import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { InstancePaths } from '../home.ts';

/** Command rules shipped in agent/permissions.json. */
export interface AgentPermissions {
	allow: string[];
	deny: string[];
}

export async function loadAgentPermissions(agentDir: string): Promise<AgentPermissions> {
	const raw = JSON.parse(
		await readFile(join(agentDir, 'permissions.json'), 'utf8')
	) as Partial<AgentPermissions>;
	if (!Array.isArray(raw.allow) || !Array.isArray(raw.deny)) {
		throw new Error(`${agentDir}/permissions.json must have "allow" and "deny" arrays`);
	}
	return { allow: raw.allow, deny: raw.deny };
}

/**
 * Locations under the user's home the agent must never read, even through a child process.
 * Shell rc files are here because they commonly export secrets (API keys, tokens).
 */
export const SECRET_READ_PATHS = [
	'.ssh',
	'.aws',
	'.gnupg',
	'.config/gh',
	'.claude',
	'.netrc',
	'.npmrc',
	'.docker',
	'.kube',
	'.zshrc',
	'.zprofile',
	'.zshenv',
	'.bashrc',
	'.bash_profile',
	'.profile',
	'Library/Keychains'
] as const;

/**
 * Files the agent must not read inside its extra read-only directories (the user's repos): local
 * secrets that are commonly present in a checkout but never committed. Git-style globs, matched at
 * any depth below each directory.
 */
export const SECRET_FILE_PATTERNS = ['.env', '.env.*', '*.pem', '*.key'] as const;

/** Hosts the agent's shell commands may reach. */
export const ALLOWED_DOMAINS = ['github.com', 'api.github.com'] as const;

export interface AgentSettingsInput {
	paths: InstancePaths;
	/** Directory of this run, inside state/run/. Holds the settings and persona files. */
	runDir: string;
	/** The engine's agent/ directory (plugin, persona, permissions). Never writable. */
	agentDir: string;
	permissions: AgentPermissions;
	/** Extra read-only directories, e.g. authority repos under the projects root. */
	readDirs?: string[];
	/** Extra allow rules. Used by the lockdown test; deny rules still win. */
	extraAllow?: string[];
	home?: string;
}

/** Files of a run that the agent must not change mid-run, although they sit in state/. */
export function protectedRunFiles(runDir: string) {
	return {
		settings: join(runDir, 'settings.json'),
		persona: join(runDir, 'system-prompt.md')
	};
}

/**
 * Build the settings file passed to `claude -p --restricted --settings <file>`.
 *
 * `--restricted` ignores user, project and local settings and all CLAUDE.md files, so this file is
 * the agent's entire configuration. Two layers enforce the boundary:
 * - permissions: the command allowlist (dontAsk denies anything unlisted) and file-tool rules;
 * - sandbox: OS-level limits on every shell command and its children (writes, reads, network).
 *
 * All paths are absolute: sandbox "." would resolve relative to this file's directory.
 */
export function buildAgentSettings(input: AgentSettingsInput) {
	const home = input.home ?? homedir();
	const { paths, runDir, agentDir, permissions } = input;
	const run = protectedRunFiles(runDir);
	// Read/Edit rules use "//" for absolute paths.
	const abs = (p: string) => `/${p}`;
	const secrets = SECRET_READ_PATHS.map((p) => join(home, p));
	const readDirs = input.readDirs ?? [];
	// `**/` also matches directly below the directory, as in .gitignore.
	const secretFiles = readDirs.flatMap((dir) =>
		SECRET_FILE_PATTERNS.map((pattern) => `${dir}/**/${pattern}`)
	);

	return {
		autoMemoryEnabled: false,
		permissions: {
			defaultMode: 'dontAsk',
			// File tools may reach the instance and the PR worktrees (under state/) besides the run dir.
			// Not --add-dir: that would also load .claude/skills shipped inside a PR's worktree.
			additionalDirectories: [paths.config.root, paths.state.root, ...readDirs],
			allow: [
				...permissions.allow,
				...(input.extraAllow ?? []),
				`Edit(${abs(paths.state.root)}/**)`
			],
			deny: [
				...permissions.deny,
				`Edit(${abs(paths.config.root)}/**)`,
				`Edit(${abs(agentDir)}/**)`,
				`Edit(${abs(run.settings)})`,
				`Edit(${abs(run.persona)})`,
				...readDirs.map((d) => `Edit(${abs(d)}/**)`),
				...secrets.map((p) => `Read(${abs(p)}/**)`),
				...secrets.map((p) => `Read(${abs(p)})`),
				...secretFiles.map((p) => `Read(${abs(p)})`)
			]
		},
		sandbox: {
			enabled: true,
			failIfUnavailable: true,
			allowUnsandboxedCommands: false,
			// Default true: any sandboxed command would run without matching the allowlist.
			autoAllowBashIfSandboxed: false,
			filesystem: {
				allowWrite: [paths.state.root],
				// Claude Code's sandbox makes additionalDirectories writable unless denied here, so every
				// read-only directory (config/ and readDirs) must be listed.
				denyWrite: [paths.config.root, agentDir, run.settings, run.persona, ...readDirs],
				denyRead: [...secrets, ...secretFiles]
			},
			network: {
				allowedDomains: [...ALLOWED_DOMAINS]
			}
		}
	};
}

export type AgentSettings = ReturnType<typeof buildAgentSettings>;

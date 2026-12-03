#!/usr/bin/env node
import { run } from './cli.ts';

// launchd sends SIGTERM on logout, shutdown and uninstall; Ctrl-C sends SIGINT. Either stops the
// review in flight through its abort signal, so its worktree is removed before exiting.
const controller = new AbortController();
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => controller.abort());

process.exitCode = await run(process.argv.slice(2), undefined, undefined, controller.signal);

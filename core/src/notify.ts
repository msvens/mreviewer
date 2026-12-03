import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Show the user a notification. Failing to notify never fails the caller. */
export type Notifier = (title: string, message: string) => Promise<void>;

/**
 * macOS notification through osascript. Title and message go in as arguments, never into the
 * script text, so PR titles cannot break out of the AppleScript string.
 */
export const macosNotifier: Notifier = async (title, message) => {
	try {
		await execFileAsync('osascript', [
			'-e',
			'on run argv',
			'-e',
			'display notification (item 2 of argv) with title (item 1 of argv)',
			'-e',
			'end run',
			title,
			message
		]);
	} catch {
		// Notifications are best effort (no GUI session under some launchd setups).
	}
};

export const silentNotifier: Notifier = async () => {};

export function notifierFor(mode: 'macos' | 'none'): Notifier {
	return mode === 'macos' && process.platform === 'darwin' ? macosNotifier : silentNotifier;
}

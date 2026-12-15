import { instancePaths, resolveHome, UI_PORT, uiToken } from '@mreviewer/core';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';

// One above the always-on UI service, so `pnpm dev` and the service can run side by side.
const DEV_PORT = UI_PORT + 1;

/**
 * `vite dev` uses the instance's persistent token like `mreviewer ui` does, set before the server
 * code loads, and prints a ready-to-click link next to Vite's own URL. Cookies are per host, not
 * per port, so a browser signed in to the service is signed in here too.
 */
function devToken(): Plugin {
	return {
		name: 'mreviewer-dev-token',
		apply: 'serve',
		async configureServer(server) {
			// Vitest runs a Vite server too: tests never touch the real instance.
			if (process.env.VITEST) return;
			const token = (process.env.MREVIEWER_UI_TOKEN ||= await uiToken(
				instancePaths(resolveHome())
			));
			server.httpServer?.once('listening', () =>
				setTimeout(() =>
					server.config.logger.info(`  ➜  mreviewer: http://127.0.0.1:${DEV_PORT}/?token=${token}`)
				)
			);
		}
	};
}

export default defineConfig({
	plugins: [
		devToken(),
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// A local Node server: pages load through core on the server (SSR, form actions).
			// `mreviewer ui` runs the build bound to 127.0.0.1.
			adapter: adapter()
		}),
		// Renders Svelte components into jsdom for @testing-library/svelte tests. Test-only.
		svelteTesting()
	],
	server: {
		host: '127.0.0.1',
		port: DEV_PORT,
		strictPort: true
	},
	test: {
		// Components render into jsdom; server code runs in plain Node, as in production.
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'client',
					environment: 'jsdom',
					setupFiles: ['src/setupTests.ts'],
					include: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			},
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});

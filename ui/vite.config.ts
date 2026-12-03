import { randomBytes } from 'node:crypto';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';

const DEV_PORT = 4319;

/**
 * `vite dev` gets an access token like `mreviewer ui` does: made here, before the server code
 * loads, and printed as a ready-to-click link next to Vite's own URL.
 */
function devToken(): Plugin {
	return {
		name: 'mreviewer-dev-token',
		apply: 'serve',
		configureServer(server) {
			const token = (process.env.MREVIEWER_UI_TOKEN ||= randomBytes(32).toString('base64url'));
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

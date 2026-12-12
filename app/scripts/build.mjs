// Builds the app into out/: the main process and the preload with esbuild, the window with Vite.
import { svelte } from '@sveltejs/vite-plugin-svelte';
import esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));

await esbuild.build({
	entryPoints: [`${root}src/main/index.ts`],
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	outfile: `${root}out/main.mjs`,
	external: ['electron'],
	logLevel: 'warning'
});

// A sandboxed preload must be CommonJS.
await esbuild.build({
	entryPoints: [`${root}src/preload/index.ts`],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node22',
	outfile: `${root}out/preload.cjs`,
	external: ['electron'],
	logLevel: 'warning'
});

await build({
	root: `${root}src/renderer`,
	base: './',
	logLevel: 'warn',
	plugins: [svelte()],
	build: { outDir: `${root}out/renderer`, emptyOutDir: true, target: 'chrome140' }
});

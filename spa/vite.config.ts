import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte({ configFile: false })],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    // The page imports the Worker's shared types and its validator of formats from outside its own folder.
    fs: { allow: ['.', '../src/types.ts', '../src/parse/definition.ts'] },
    // `just dev` runs the Worker, with Access stood in for, on 8787.
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true }
    }
  }
});

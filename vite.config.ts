import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'ui',
  plugins: [preact(), tailwindcss()],
  build: { outDir: '../dist/ui', emptyOutDir: true },
  server: { proxy: { '/api': { target: 'http://localhost:8080', ws: true } } },
});

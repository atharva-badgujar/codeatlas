import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `codeatlas view` serves ./dist and the /api endpoints. For `vite dev`, proxy /api to a running viewer.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { host: '127.0.0.1', proxy: { '/api': 'http://127.0.0.1:4173' } },
  build: { outDir: 'dist', sourcemap: false },
});

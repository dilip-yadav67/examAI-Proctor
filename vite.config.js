import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev:client` -> hot reload on :5173, API/vendor proxied to the Express server on :3000
export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000', '/vendor': 'http://localhost:3000' } },
});

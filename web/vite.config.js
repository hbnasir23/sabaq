import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Served by Express at /admin in production; in dev, Vite proxies API calls to the backend.
export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/dev': 'http://localhost:3000', '/readyz': 'http://localhost:3000' },
  },
});

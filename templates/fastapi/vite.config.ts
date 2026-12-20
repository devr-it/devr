import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import devrLoc from './devr-loc';

// The FastAPI server (`npm run dev:api`, or API_URL) answers /api and /docs; Vite forwards them.
const api = process.env.API_URL ?? 'http://localhost:8000';

export default defineConfig(({ command }) => ({
  // In development, devrLoc lets Devr's visual editor map the preview to the code.
  plugins: [react({ babel: { plugins: command === 'serve' ? [devrLoc] : [] } })],
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/docs': { target: api, changeOrigin: true },
    },
  },
}));

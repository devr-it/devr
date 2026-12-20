import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import devrLoc from './devr-loc';

// The API runs on its own port in development (above Vite's, so the preview shows the web app); Vite forwards /api and /docs to it.
const api = `http://localhost:${process.env.API_PORT ?? 8787}`;

export default defineConfig(({ command }) => ({
  // In development, devrLoc lets Devr's visual editor map the preview to the code.
  plugins: [react({ babel: { plugins: command === 'serve' ? [devrLoc] : [] } })],
  server: {
    proxy: {
      '/api': api,
      '/docs': api,
    },
  },
}));

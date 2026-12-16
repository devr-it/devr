import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import devrLoc from './devr-loc'

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  // In development, devrLoc lets Devr's visual editor map the preview to the code.
  plugins: [react({ babel: { plugins: command === 'serve' ? [devrLoc] : [] } })],
}))

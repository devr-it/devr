import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { app } from './app';
import { databaseKind } from './db/client';

/*
 * Entry point. Importing the database runs the migrations first, so the
 * server only starts once the schema is up to date.
 * Development: the API listens on API_PORT (8787) and Vite serves the web app.
 * Production: one server on PORT serves the API, /docs and the built web app.
 */

const production = process.env.NODE_ENV === 'production';
const port = Number(production ? (process.env.PORT ?? 3000) : (process.env.API_PORT ?? 8787));

if (production && existsSync('dist')) {
  const assets = serveStatic({ root: './dist' });
  const shell = serveStatic({ path: './dist/index.html' });

  // Built files, then the app shell for client-side routes; unknown /api paths stay JSON 404s.
  app.use('*', (c, next) => (c.req.path.startsWith('/api') ? next() : assets(c, next)));
  app.get('*', (c, next) => (c.req.path.startsWith('/api') ? next() : shell(c, next)));
}

if (production && databaseKind === 'pglite') {
  console.warn('DATABASE_URL is not set: using the built-in PGlite database. Set DATABASE_URL in production.');
}

serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`API ready on http://localhost:${info.port} (database: ${databaseKind})`);
});

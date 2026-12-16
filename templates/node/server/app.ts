import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { csrfGuard } from './auth/middleware';
import { authApi } from './auth/routes';
import { docsPage } from './docs';
import { type ApiError, validationHook } from './errors';
import { connectionsApi } from './routes/connections';
import { health } from './routes/health';
import { notesApi } from './routes/notes';

/*
 * The whole HTTP API. Every route lives under /api and is described in the
 * OpenAPI spec (/api/openapi.json), which the public /docs page renders.
 * Add a resource: create server/routes/<name>.ts like notes.ts and mount it below.
 * Sign-in lives in server/auth/ (/api/auth/signup, login, logout, me).
 * Connections to people's own tools: server/connections.ts and /api/connections.
 */

const api = new OpenAPIHono({ defaultHook: validationHook })
  .route('/', health)
  .route('/', authApi)
  .route('/', connectionsApi)
  .route('/', notesApi);

export const app = new OpenAPIHono();

// Requests that change something must come from this app's own pages (see server/auth/middleware.ts).
app.use('/api/*', csrfGuard);

app.route('/api', api);

app.doc31('/api/openapi.json', {
  openapi: '3.1.0',
  info: { title: 'App API', version: '1.0.0', description: 'Every endpoint of this app.' },
});

app.get('/docs', (c) => c.html(docsPage('/api/openapi.json')));

app.notFound((c) => {
  if (c.req.path.startsWith('/api')) {
    return c.json({ error: { code: 'not_found', message: 'No such endpoint' } } satisfies ApiError, 404);
  }

  return c.text('Not found', 404);
});

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: { code: 'http_error', message: error.message } } satisfies ApiError, error.status);
  }

  console.error(error);

  // Never send stack traces or SQL to clients.
  return c.json({ error: { code: 'server_error', message: 'Something went wrong' } } satisfies ApiError, 500);
});

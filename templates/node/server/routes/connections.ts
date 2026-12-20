import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { requireUser, type AuthEnv } from '../auth/middleware';
import { ConnectionError, connectionsFor } from '../connections';
import { ErrorSchema, validationHook, type ApiError } from '../errors';

/*
 * The signed-in person's connections to their own tools (see server/connections.ts):
 * list them, start connecting one (the browser opens connectLink), disconnect.
 * Calls to a tool's API belong in the resource's own routes, through
 * connectionsFor(c.get('user')).request(...).
 */

const ConnectionSchema = z
  .object({
    provider: z.string(),
    label: z.string(),
    mode: z.enum(['per-person', 'shared']),
    connected: z.boolean(),
    connectedAt: z.string().nullable(),
    broken: z.boolean(),
    available: z.boolean(),
    canManage: z.boolean(),
  })
  .openapi('Connection');

const ProviderParam = z.object({
  provider: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
    .openapi({ param: { name: 'provider', in: 'path' } }),
});

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const failed = json(ErrorSchema, 'Not available (the message says why)');

/** Devr's message, in this app's error shape. */
export function connectionFailure(error: unknown) {
  if (error instanceof ConnectionError) {
    const status = ([400, 401, 403, 404, 409, 424, 429, 503].includes(error.status) ? error.status : 502) as
      | 400
      | 401
      | 403
      | 404
      | 409
      | 424
      | 429
      | 502
      | 503;

    return { body: { error: { code: error.code, message: error.message } } satisfies ApiError, status };
  }

  throw error;
}

export const connectionsApi = new OpenAPIHono<AuthEnv>({ defaultHook: validationHook })
  .openapi(
    createRoute({
      method: 'get',
      path: '/connections',
      tags: ['Connections'],
      middleware: [requireUser] as const,
      summary: 'The tools this app can connect to, and which are connected',
      responses: { 200: json(z.array(ConnectionSchema), 'Connections'), 503: failed },
    }),
    async (c) => {
      try {
        return c.json(await connectionsFor(c.get('user')).list(), 200);
      } catch (error) {
        const failure = connectionFailure(error);
        return c.json(failure.body, failure.status as 503);
      }
    },
  )
  .openapi(
    createRoute({
      method: 'post',
      path: '/connections/{provider}/connect',
      tags: ['Connections'],
      middleware: [requireUser] as const,
      request: { params: ProviderParam },
      summary: 'Start connecting a tool: open connectLink in a pop-up',
      responses: { 200: json(z.object({ connectLink: z.string() }), 'Where to sign in to the tool'), 503: failed },
    }),
    async (c) => {
      try {
        const session = await connectionsFor(c.get('user')).connect(c.req.valid('param').provider);
        return c.json({ connectLink: session.connectLink }, 200);
      } catch (error) {
        const failure = connectionFailure(error);
        return c.json(failure.body, failure.status as 503);
      }
    },
  )
  .openapi(
    createRoute({
      method: 'delete',
      path: '/connections/{provider}',
      tags: ['Connections'],
      middleware: [requireUser] as const,
      request: { params: ProviderParam },
      summary: 'Disconnect a tool',
      responses: { 200: json(z.object({ disconnected: z.number() }), 'Disconnected'), 503: failed },
    }),
    async (c) => {
      try {
        return c.json(await connectionsFor(c.get('user')).disconnect(c.req.valid('param').provider), 200);
      } catch (error) {
        const failure = connectionFailure(error);
        return c.json(failure.body, failure.status as 503);
      }
    },
  );

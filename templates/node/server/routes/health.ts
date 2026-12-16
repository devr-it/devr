import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { databaseKind, db } from '../db/client';

const route = createRoute({
  method: 'get',
  path: '/health',
  tags: ['System'],
  summary: 'Health check',
  responses: {
    200: {
      description: 'The server and the database are up',
      content: {
        'application/json': {
          schema: z.object({ ok: z.boolean(), database: z.enum(['postgres', 'pglite']) }),
        },
      },
    },
  },
});

export const health = new OpenAPIHono().openapi(route, async (c) => {
  await db.execute(sql`select 1`);
  return c.json({ ok: true, database: databaseKind }, 200);
});

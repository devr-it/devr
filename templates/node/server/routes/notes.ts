import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, desc, eq } from 'drizzle-orm';
import { requireUser, type AuthEnv } from '../auth/middleware';
import { db } from '../db/client';
import { notes, type Note } from '../db/schema';
import { ErrorSchema, validationHook } from '../errors';

/*
 * Example resource: list, create, read, update and delete notes. Copy this
 * file for each new resource, then mount it in server/app.ts.
 *
 * Every route requires a signed-in user (requireUser) and only ever touches
 * that user's own notes: each query filters on ownerId = c.get('user').id, so
 * another person's id answers 404, exactly like a missing one.
 */

const NoteSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    body: z.string(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Note');

const NoteInput = z
  .object({
    title: z.string().trim().min(1, 'Add a title').max(200),
    body: z.string().max(10_000).default(''),
  })
  .openapi('NoteInput');

const NoteUpdate = NoteInput.partial().openapi('NoteUpdate');
const IdParam = z.object({ id: z.string().uuid().openapi({ param: { name: 'id', in: 'path' } }) });

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const notFound = json(ErrorSchema, 'No note with this id');
const unauthenticated = json(ErrorSchema, 'Not signed in');
const invalid = json(ErrorSchema, 'The request did not pass validation');

const toJson = ({ ownerId: _ownerId, ...note }: Note) => ({
  ...note,
  createdAt: note.createdAt.toISOString(),
  updatedAt: note.updatedAt.toISOString(),
});

const missing = { error: { code: 'not_found', message: 'Note not found' } } as const;

const mine = (userId: string, id: string) => and(eq(notes.id, id), eq(notes.ownerId, userId));

export const notesApi = new OpenAPIHono<AuthEnv>({ defaultHook: validationHook })
  .openapi(
    createRoute({
      method: 'get',
      path: '/notes',
      tags: ['Notes'],
      middleware: [requireUser] as const,
      summary: 'List notes, newest first',
      responses: { 200: json(z.array(NoteSchema), 'Your notes'), 401: unauthenticated },
    }),
    async (c) => {
      const rows = await db
        .select()
        .from(notes)
        .where(eq(notes.ownerId, c.get('user').id))
        .orderBy(desc(notes.createdAt));
      return c.json(rows.map(toJson), 200);
    },
  )
  .openapi(
    createRoute({
      method: 'post',
      path: '/notes',
      tags: ['Notes'],
      middleware: [requireUser] as const,
      summary: 'Create a note',
      request: { body: { content: { 'application/json': { schema: NoteInput } }, required: true } },
      responses: { 201: json(NoteSchema, 'The new note'), 400: invalid, 401: unauthenticated },
    }),
    async (c) => {
      const [row] = await db
        .insert(notes)
        .values({ ...c.req.valid('json'), ownerId: c.get('user').id })
        .returning();
      return c.json(toJson(row), 201);
    },
  )
  .openapi(
    createRoute({
      method: 'get',
      path: '/notes/{id}',
      tags: ['Notes'],
      middleware: [requireUser] as const,
      summary: 'Get one note',
      request: { params: IdParam },
      responses: { 200: json(NoteSchema, 'The note'), 400: invalid, 401: unauthenticated, 404: notFound },
    }),
    async (c) => {
      const [row] = await db.select().from(notes).where(mine(c.get('user').id, c.req.valid('param').id));
      return row ? c.json(toJson(row), 200) : c.json(missing, 404);
    },
  )
  .openapi(
    createRoute({
      method: 'patch',
      path: '/notes/{id}',
      tags: ['Notes'],
      middleware: [requireUser] as const,
      summary: 'Change a note',
      request: { params: IdParam, body: { content: { 'application/json': { schema: NoteUpdate } }, required: true } },
      responses: { 200: json(NoteSchema, 'The changed note'), 400: invalid, 401: unauthenticated, 404: notFound },
    }),
    async (c) => {
      const [row] = await db
        .update(notes)
        .set({ ...c.req.valid('json'), updatedAt: new Date() })
        .where(mine(c.get('user').id, c.req.valid('param').id))
        .returning();
      return row ? c.json(toJson(row), 200) : c.json(missing, 404);
    },
  )
  .openapi(
    createRoute({
      method: 'delete',
      path: '/notes/{id}',
      tags: ['Notes'],
      middleware: [requireUser] as const,
      summary: 'Delete a note',
      request: { params: IdParam },
      responses: { 204: { description: 'Deleted' }, 400: invalid, 401: unauthenticated, 404: notFound },
    }),
    async (c) => {
      const deleted = await db
        .delete(notes)
        .where(mine(c.get('user').id, c.req.valid('param').id))
        .returning({ id: notes.id });
      return deleted.length > 0 ? c.body(null, 204) : c.json(missing, 404);
    },
  );

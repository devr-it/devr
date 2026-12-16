import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { getConnInfo } from '@hono/node-server/conninfo';
import { count, eq, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { db } from '../db/client';
import { users, type User } from '../db/schema';
import { ErrorSchema, validationHook } from '../errors';
import { requireUser, type AuthEnv } from './middleware';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password';
import { loginLimiter } from './rate-limit';
import { endSession, publicUser, startSession } from './session';

/*
 * /api/auth/signup, /login, /logout, /me. The first account becomes "admin",
 * everyone after that "member". Set ALLOW_SIGNUP=false to close sign-up once
 * the first account exists (admins then add people another way).
 */

const UserSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    name: z.string(),
    role: z.enum(['admin', 'member']),
  })
  .openapi('User');

const Email = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);

const SignupInput = z
  .object({
    email: Email,
    password: z.string().min(8, 'Use at least 8 characters').max(256),
    name: z.string().trim().max(80).default(''),
  })
  .openapi('SignupInput');

const LoginInput = z.object({ email: Email, password: z.string().max(256) }).openapi('LoginInput');

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const userBody = json(z.object({ user: UserSchema }), 'The signed-in user');
const error = (description: string) => json(ErrorSchema, description);

function clientAddress(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();

  if (forwarded) {
    return forwarded;
  }

  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

type Role = 'admin' | 'member';

export const authApi = new OpenAPIHono<AuthEnv>({ defaultHook: validationHook })
  .openapi(
    createRoute({
      method: 'post',
      path: '/auth/signup',
      tags: ['Account'],
      summary: 'Create an account and sign in (the first account is the admin)',
      request: { body: { content: { 'application/json': { schema: SignupInput } }, required: true } },
      responses: {
        201: userBody,
        400: error('The request did not pass validation'),
        403: error('Sign-up is closed'),
        409: error('An account with this email exists'),
      },
    }),
    async (c) => {
      const input = c.req.valid('json');
      const passwordHash = await hashPassword(input.password);

      // The lock makes "is this the first account?" and the insert one step, so two first sign-ups cannot both be admin.
      const created = await db.transaction(async (tx) => {
        await tx.execute(sql`lock table ${users} in share row exclusive mode`);
        const [{ total }] = await tx.select({ total: count() }).from(users);

        if (total > 0 && process.env.ALLOW_SIGNUP === 'false') {
          return 'closed' as const;
        }

        const role: Role = total === 0 ? 'admin' : 'member';
        const inserted: User[] = await tx
          .insert(users)
          .values({ email: input.email, name: input.name, passwordHash, role })
          .onConflictDoNothing({ target: users.email })
          .returning();

        return inserted.length ? inserted[0] : ('taken' as const);
      });

      if (created === 'closed') {
        return c.json(
          { error: { code: 'signup_closed', message: 'Sign-up is closed. Ask an admin for access.' } },
          403,
        );
      }

      if (created === 'taken') {
        return c.json(
          { error: { code: 'email_taken', message: 'An account with this email exists. Sign in instead.' } },
          409,
        );
      }

      await startSession(c, created.id);

      return c.json({ user: UserSchema.parse(publicUser(created)) }, 201);
    },
  )
  .openapi(
    createRoute({
      method: 'post',
      path: '/auth/login',
      tags: ['Account'],
      summary: 'Sign in',
      request: { body: { content: { 'application/json': { schema: LoginInput } }, required: true } },
      responses: {
        200: userBody,
        400: error('The request did not pass validation'),
        401: error('Wrong email or password'),
        429: error('Too many attempts; try again later'),
      },
    }),
    async (c) => {
      const { email, password } = c.req.valid('json');
      const address = clientAddress(c);
      const wait = loginLimiter.retryAfter(email, address);

      if (wait > 0) {
        c.header('Retry-After', String(wait));
        return c.json({ error: { code: 'throttled', message: 'Too many attempts. Try again in a few minutes.' } }, 429);
      }

      const [user] = await db.select().from(users).where(eq(users.email, email));

      // Unknown emails still cost one hash, so response time does not reveal which emails have accounts.
      const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);

      if (!user || !ok) {
        loginLimiter.fail(email, address);
        return c.json({ error: { code: 'invalid_credentials', message: 'Email or password is wrong.' } }, 401);
      }

      loginLimiter.succeed(email, address);
      await startSession(c, user.id);

      return c.json({ user: UserSchema.parse(publicUser(user)) }, 200);
    },
  )
  .openapi(
    createRoute({
      method: 'post',
      path: '/auth/logout',
      tags: ['Account'],
      summary: 'Sign out of this device',
      responses: { 204: { description: 'Signed out' } },
    }),
    async (c) => {
      await endSession(c);
      return c.body(null, 204);
    },
  )
  .openapi(
    createRoute({
      method: 'get',
      path: '/auth/me',
      tags: ['Account'],
      summary: 'The signed-in user',
      middleware: [requireUser] as const,
      responses: { 200: userBody, 401: error('Not signed in') },
    }),
    (c) => c.json({ user: UserSchema.parse(publicUser(c.get('user'))) }, 200),
  );

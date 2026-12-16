import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { db } from '../db/client';
import { sessions, users, type User } from '../db/schema';

/*
 * Sessions: a random token in an HttpOnly cookie; the database keeps only its
 * SHA-256, so a leaked database cannot be used to sign in.
 *
 * Cookie attributes:
 * - production (the deployed app, its own site): HttpOnly; Secure; SameSite=Lax
 * - everywhere else (the preview runs inside Devr in a cross-site frame):
 *   HttpOnly; Secure; SameSite=None; Partitioned, so the browser keeps the
 *   cookie for this frame only. Unsafe requests also need the X-Requested-With
 *   header (see csrfGuard), since SameSite=None alone does not stop other sites.
 */

export const SESSION_COOKIE = '__Host-session';
export const SESSION_DAYS = 30;

export type AuthUser = Pick<User, 'id' | 'email' | 'name' | 'role'>;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function sessionCookie(
  token: string,
  maxAgeSeconds: number,
  production = process.env.NODE_ENV === 'production',
) {
  const site = production ? 'SameSite=Lax' : 'SameSite=None; Partitioned';

  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; ${site}; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookie(production = process.env.NODE_ENV === 'production') {
  return sessionCookie('', 0, production);
}

export function publicUser(user: AuthUser): AuthUser {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

/** Creates a session for the user and sets the cookie on the response. */
export async function startSession(c: Context, userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);

  await db.insert(sessions).values({ id: hashToken(token), userId, expiresAt });

  // Expired sessions are cleaned up as new ones start.
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));

  c.header('Set-Cookie', sessionCookie(token, SESSION_DAYS * 86_400), { append: true });
}

/** Deletes the current session (if any) and clears the cookie. */
export async function endSession(c: Context): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);

  if (token) {
    await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
  }

  c.header('Set-Cookie', clearSessionCookie(), { append: true });
}

/** The signed-in user for this request, or null. */
export async function sessionUser(c: Context): Promise<AuthUser | null> {
  const token = getCookie(c, SESSION_COOKIE);

  if (!token || token.length > 100) {
    return null;
  }

  const [row] = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, hashToken(token)), gt(sessions.expiresAt, new Date())));

  return row ?? null;
}

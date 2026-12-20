import { createMiddleware } from 'hono/factory';
import type { ApiError } from '../errors';
import { sessionUser, type AuthUser } from './session';

/*
 * Route guards. Every route that reads or changes app data uses requireUser
 * (or requireRole), and then checks that the record belongs to c.get('user')
 * (see server/routes/notes.ts).
 */

export type AuthEnv = { Variables: { user: AuthUser } };

const deny = (code: 'unauthenticated' | 'forbidden', message: string) =>
  ({ error: { code, message } }) satisfies ApiError;

/** 401 unless signed in; the user is then available as c.get('user'). */
export const requireUser = createMiddleware<AuthEnv>(async (c, next) => {
  const user = await sessionUser(c);

  if (!user) {
    return c.json(deny('unauthenticated', 'Sign in to continue'), 401);
  }

  c.set('user', user);
  await next();
});

/** 401 unless signed in, 403 unless the user has one of the roles. */
export const requireRole = (...roles: string[]) =>
  createMiddleware<AuthEnv>(async (c, next) => {
    const user = await sessionUser(c);

    if (!user) {
      return c.json(deny('unauthenticated', 'Sign in to continue'), 401);
    }

    if (!roles.includes(user.role)) {
      return c.json(deny('forbidden', 'You do not have permission to do that'), 403);
    }

    c.set('user', user);
    await next();
  });

/*
 * Cross-site request protection for every /api route: a request that changes
 * something must carry X-Requested-With (src/lib/api.ts sends it). Browsers
 * only let this site's own scripts add that header, so a form or script on
 * another site cannot act as the signed-in user.
 */
export const csrfGuard = createMiddleware(async (c, next) => {
  const safe = c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS';

  if (!safe && !c.req.header('x-requested-with')) {
    return c.json(deny('forbidden', 'Missing X-Requested-With header'), 403);
  }

  await next();
});

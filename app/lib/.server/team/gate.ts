import { cloudExtension } from '@devr/cloud/extension';
import { getUserFromRequest, readSessionToken, type TeamUser } from './auth';
import { entryRedirect, hasSetupLaterCookie, isPublicPage, PUBLIC_PAGE_PREFIXES, PUBLIC_PAGES } from './entry';
import { isTeamModeConfigured, type TeamEnv } from './sql';
import { inOrg } from './tenant';
import { getSetupStatus, type SetupStatus } from './workspace-keys';
import { editionName } from '~/lib/edition';

/*
 * Every request passes through here before React Router sees it. With team mode
 * configured (DATABASE_URL set), only these paths are reachable without a session.
 * Page visits are also routed by entryRedirect (first-run setup, landing page).
 */
const PUBLIC_PATHS = new Set([...PUBLIC_PAGES, '/api/health', '/favicon.ico', '/robots.txt']);

const PUBLIC_PREFIXES = [
  '/invite/',
  '/reset/',
  '/assets/',
  '/icons/',
  '/__manifest',
  '/api/og/',
  ...PUBLIC_PAGE_PREFIXES,
];

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/*
 * Callbacks another service makes (listed by the Cloud code). The caller has no
 * session and no Origin of ours, so exactly these paths, and only for POST, skip
 * the sign-in and cross-origin checks; each route refuses anything without the
 * caller's valid signature. Everything else (method, rate limits, headers) still applies.
 */
const SIGNED_POST_PATHS: ReadonlySet<string> = new Set(cloudExtension.signedPostPaths);

export function isSignedCallback(request: Request, pathname: string): boolean {
  return request.method === 'POST' && SIGNED_POST_PATHS.has(pathname);
}

export type GateResult = { response: Response } | { user: TeamUser | null };

/*
 * React Router submits forms and loads data from "<route>.data" when client JS is
 * running (e.g. POST /login.data), so those count as the route they belong to.
 */
function routePath(rawPathname: string): string {
  return rawPathname.endsWith('.data') ? rawPathname.slice(0, -'.data'.length) || '/' : rawPathname;
}

/** Static files from build/client (fonts, images, worker scripts). API paths never qualify. */
function isFilePath(rawPathname: string): boolean {
  return !rawPathname.startsWith('/api/') && /\.[a-z0-9]+$/i.test(rawPathname) && !rawPathname.endsWith('.data');
}

function isPublicPath(rawPathname: string): boolean {
  const pathname = routePath(rawPathname);

  if (PUBLIC_PATHS.has(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return true;
  }

  return isFilePath(rawPathname);
}

/*
 * Cookies are SameSite=Lax, which already blocks cross-site POSTs from carrying the
 * session. This also rejects any mutating request whose Origin is another site.
 */
function isCrossOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');

  if (!origin || origin === 'null') {
    return false;
  }

  const forwardedHost = request.headers.get('X-Forwarded-Host') ?? request.headers.get('Host');
  const expectedHost = forwardedHost?.split(',')[0].trim() || new URL(request.url).host;

  try {
    return new URL(origin).host !== expectedHost;
  } catch {
    return true;
  }
}

// Relative Location: behind Railway's proxy the request URL's host may not be the public one.
const redirectTo = (target: string) => new Response(null, { status: 302, headers: { Location: target } });

export async function teamGate(request: Request, env: TeamEnv): Promise<GateResult> {
  if (!isTeamModeConfigured(env)) {
    return { user: null };
  }

  const url = new URL(request.url);

  if (isSignedCallback(request, url.pathname)) {
    return { user: null };
  }

  if (MUTATING_METHODS.has(request.method) && isCrossOrigin(request)) {
    return { response: new Response('Cross-origin request blocked', { status: 403 }) };
  }

  const open = isPublicPath(url.pathname);
  const wantsHtml = request.method === 'GET' && (request.headers.get('Accept') ?? '').includes('text/html');
  const isPage = wantsHtml && !url.pathname.startsWith('/api/') && !isFilePath(url.pathname);

  // Static files and health checks never need the database (public pages still want the signed-in user).
  if (open && !isPage && !isPublicPage(routePath(url.pathname))) {
    return { user: null };
  }

  let user: TeamUser | null = null;

  if (readSessionToken(request)) {
    try {
      user = await getUserFromRequest(env, request);
    } catch (error) {
      console.error('Team auth check failed', error);

      if (!open) {
        return { response: new Response('Sign-in service unavailable. Try again shortly.', { status: 503 }) };
      }
    }
  }

  let status: SetupStatus | null = null;

  if (isPage) {
    try {
      // The signed-in person's organization (AI keys); whether anyone has set the server up at all.
      status = await inOrg(user?.orgId, () => getSetupStatus(env));
    } catch (error) {
      // Never block the site on a status check; the pages themselves report a database problem.
      console.error('Setup status check failed', error);
    }
  }

  const target = entryRedirect({
    pathname: url.pathname,
    search: url.search,
    isPage,
    status,
    user,
    setupDeferred: hasSetupLaterCookie(request),
    openSignup: editionName(env) === 'cloud',
  });

  if (target) {
    return { response: redirectTo(target) };
  }

  if (user || open) {
    return { user };
  }

  return {
    response: Response.json({ error: 'Sign in required' }, { status: 401, headers: { 'Cache-Control': 'no-store' } }),
  };
}

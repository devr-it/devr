import { cloudExtension } from '@devr/cloud/extension';
import { isAdminRole } from '~/lib/team/roles';

/*
 * Where a page visit goes in team mode, before React Router renders anything.
 * Kept free of I/O so the rules can be tested directly; teamGate supplies the
 * facts (setup status, signed-in user).
 *
 * 1. No admin yet: every page leads to /setup (first-run setup).
 * 2. Signed-in admin, no AI key anywhere: the Studio home leads to /setup,
 *    unless they chose "Set up later" (a short-lived cookie).
 * 3. Signed-out visitor at /: the public landing page on Devr Cloud, sign-in on a self-hosted server.
 * 4. Signed-out visitor anywhere else that needs an account: sign in, then back.
 */

export const SETUP_PATH = '/setup';
export const LANDING_PATH = '/welcome';
export const SETUP_LATER_COOKIE = 'devr_setup_later';

/** Pages anyone can open without an account (with the Cloud code: its public pages too). */
export const PUBLIC_PAGES = new Set<string>([
  '/login',
  '/forgot',
  '/email/unsubscribe',
  LANDING_PATH,
  SETUP_PATH,
  ...cloudExtension.publicPages,
]);

/**
 * Public pages under a path: an app's remix page and share links (each checks its own access), and
 * "Continue with Google / GitHub" (/auth/:provider and its callback, which sign people in).
 */
export const PUBLIC_PAGE_PREFIXES: readonly string[] = [
  '/remix/',
  '/share/',
  '/auth/',
  ...cloudExtension.publicPagePrefixes,
];

export function isPublicPage(pathname: string): boolean {
  return PUBLIC_PAGES.has(pathname) || PUBLIC_PAGE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** Pages that stay reachable while setup is unfinished (invite and reset links are token-gated anyway). */
const SETUP_EXEMPT_PREFIXES = ['/invite/', '/reset/'];

export interface EntryFacts {
  pathname: string;
  search?: string;

  /** A full page load (GET, wants HTML, not an API or file request). */
  isPage: boolean;

  /** null when the status could not be read (database down): never redirect on a guess. */
  status: { hasAdmin: boolean; hasAiKey: boolean } | null;
  user: { role: 'owner' | 'admin' | 'member' } | null;
  setupDeferred: boolean;

  /** Devr Cloud: anyone may sign up, so a server without an owner yet does not force first-run setup. */
  openSignup?: boolean;
}

export function entryRedirect(facts: EntryFacts): string | null {
  const { pathname, search = '', isPage, status, user, setupDeferred, openSignup = false } = facts;

  if (!isPage) {
    return null;
  }

  if (status && !status.hasAdmin && !openSignup) {
    if (pathname === SETUP_PATH || SETUP_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
      return null;
    }

    return SETUP_PATH;
  }

  if (user) {
    if (status && !status.hasAiKey && isAdminRole(user.role) && pathname === '/' && !setupDeferred) {
      return SETUP_PATH;
    }

    return null;
  }

  if (isPublicPage(pathname) || SETUP_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return null;
  }

  if (pathname === '/') {
    return openSignup ? LANDING_PATH : '/login';
  }

  return `/login?next=${encodeURIComponent(pathname + search)}`;
}

export function hasSetupLaterCookie(request: Request): boolean {
  const header = request.headers.get('Cookie') ?? '';

  return header.split(';').some((part) => part.trim() === `${SETUP_LATER_COOKIE}=1`);
}

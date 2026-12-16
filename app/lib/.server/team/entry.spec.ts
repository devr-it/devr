import { beforeEach, describe, expect, it, vi } from 'vitest';
import { entryRedirect, hasSetupLaterCookie, type EntryFacts } from './entry';

const ready = { hasAdmin: true, hasAiKey: true };
const admin = { role: 'admin' as const };
const member = { role: 'member' as const };

const page = (overrides: Partial<EntryFacts>): EntryFacts => ({
  pathname: '/',
  isPage: true,
  status: ready,
  user: null,
  setupDeferred: false,
  ...overrides,
});

describe('landing page redirect', () => {
  it('sends signed-out visitors at / to the landing page', () => {
    expect(entryRedirect(page({}))).toBe('/welcome');
  });

  it('keeps signed-in people on the Studio', () => {
    expect(entryRedirect(page({ user: member }))).toBeNull();
    expect(entryRedirect(page({ user: admin }))).toBeNull();
  });

  it('sends signed-out visitors on other pages to sign in, then back', () => {
    expect(entryRedirect(page({ pathname: '/chat/abc', search: '?x=1' }))).toBe('/login?next=%2Fchat%2Fabc%3Fx%3D1');
  });

  it('leaves public pages, invite and reset links alone', () => {
    for (const pathname of [
      '/welcome',
      '/login',
      '/setup',
      '/invite/t0k',
      '/reset/t0k',
      '/remix/rooms',
      '/share/t0k',
      '/auth/google',
      '/auth/github/callback',
    ]) {
      expect(entryRedirect(page({ pathname }))).toBeNull();
    }
  });

  it('never offers Google or GitHub sign-in before setup: those pages lead to setup too', () => {
    const fresh = { hasAdmin: false, hasAiKey: false };

    expect(entryRedirect(page({ pathname: '/auth/google', status: fresh }))).toBe('/setup');
    expect(entryRedirect(page({ pathname: '/auth/github/callback', status: fresh }))).toBe('/setup');
  });

  it('never redirects API calls, data requests or files', () => {
    expect(entryRedirect(page({ isPage: false }))).toBeNull();
    expect(entryRedirect(page({ isPage: false, status: { hasAdmin: false, hasAiKey: false } }))).toBeNull();
  });

  it('still shows the landing page when the setup status is unknown (database down)', () => {
    expect(entryRedirect(page({ status: null }))).toBe('/welcome');
    expect(entryRedirect(page({ status: null, user: admin }))).toBeNull();
  });
});

describe('first-run setup guard', () => {
  const fresh = { hasAdmin: false, hasAiKey: false };

  it('sends every page to setup while there is no admin', () => {
    for (const pathname of ['/', '/welcome', '/login', '/team', '/chat/1']) {
      expect(entryRedirect(page({ pathname, status: fresh }))).toBe('/setup');
    }
  });

  it('does not loop on the setup page itself', () => {
    expect(entryRedirect(page({ pathname: '/setup', status: fresh }))).toBeNull();
  });

  it('sends an admin to setup from the Studio home when no AI key exists', () => {
    const status = { hasAdmin: true, hasAiKey: false };

    expect(entryRedirect(page({ user: admin, status }))).toBe('/setup');

    // Only the home page; the admin can still reach Team, projects and so on.
    expect(entryRedirect(page({ pathname: '/team', user: admin, status }))).toBeNull();
  });

  it('respects "Set up later"', () => {
    expect(
      entryRedirect(page({ user: admin, status: { hasAdmin: true, hasAiKey: false }, setupDeferred: true })),
    ).toBeNull();
  });

  it('never sends members to setup (they cannot finish it)', () => {
    expect(entryRedirect(page({ user: member, status: { hasAdmin: true, hasAiKey: false } }))).toBeNull();
  });

  it('reads the "Set up later" cookie', () => {
    const later = new Request('https://x/', { headers: { Cookie: 'a=b; devr_setup_later=1' } });

    expect(hasSetupLaterCookie(later)).toBe(true);
    expect(hasSetupLaterCookie(new Request('https://x/'))).toBe(false);
  });
});

/* ---------- the gate wires the facts together ---------- */

const status = vi.hoisted(() => ({
  value: { hasAdmin: true, hasAiKey: true } as { hasAdmin: boolean; hasAiKey: boolean },
}));

const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string; role: string } }));
const calls = vi.hoisted(() => ({ status: 0 }));

vi.mock('./workspace-keys', () => ({
  getSetupStatus: vi.fn(async () => {
    calls.status++;
    return status.value;
  }),
}));

vi.mock('./auth', () => ({
  readSessionToken: (request: Request) => (request.headers.get('Cookie')?.includes('session') ? 'token' : undefined),
  getUserFromRequest: vi.fn(async () => session.user),
}));

const { teamGate } = await import('./gate');

const env = { DATABASE_URL: 'postgres://example/db' };

const html = (path: string, cookie?: string) =>
  new Request(`https://studio.example${path}`, {
    headers: { Accept: 'text/html', ...(cookie ? { Cookie: cookie } : {}) },
  });

describe('team gate', () => {
  beforeEach(() => {
    status.value = { hasAdmin: true, hasAiKey: true };
    session.user = null;
    calls.status = 0;
  });

  it('shows signed-out visitors the landing page instead of the sign-in form', async () => {
    const result = await teamGate(html('/'), env);

    expect('response' in result && result.response.headers.get('Location')).toBe('/welcome');
  });

  it('lets signed-in people straight into the Studio', async () => {
    session.user = { id: 'u1', email: 'a@b.c', name: 'A', role: 'member' };

    const result = await teamGate(html('/', 'devr_team_session=session'), env);

    expect(result).toEqual({ user: session.user });
  });

  it('serves the landing page to visitors', async () => {
    expect(await teamGate(html('/welcome'), env)).toEqual({ user: null });
  });

  it('opens setup on a fresh install', async () => {
    status.value = { hasAdmin: false, hasAiKey: false };

    const result = await teamGate(html('/login'), env);

    expect('response' in result && result.response.headers.get('Location')).toBe('/setup');
    expect(await teamGate(html('/setup'), env)).toEqual({ user: null });
  });

  it('opens remix pages, share links and share cards to visitors, and still knows who is signed in', async () => {
    expect(await teamGate(html('/remix/rooms'), env)).toEqual({ user: null });
    expect(await teamGate(html('/share/abc'), env)).toEqual({ user: null });
    expect(await teamGate(new Request('https://studio.example/api/og/app/rooms.svg'), env)).toEqual({ user: null });

    // The Remix button posts to the page's data route; the action needs the member.
    session.user = { id: 'u1', email: 'a@b.c', name: 'A', role: 'member' };

    const post = new Request('https://studio.example/remix/rooms.data', {
      method: 'POST',
      headers: { Cookie: 'devr_team_session=session' },
      body: new FormData(),
    });

    expect(await teamGate(post, env)).toEqual({ user: session.user });
  });

  it('keeps the Hub behind sign-in', async () => {
    const result = await teamGate(html('/hub'), env);

    expect('response' in result && result.response.headers.get('Location')).toBe('/login?next=%2Fhub');
  });

  it('lets the setup form post without a session', async () => {
    status.value = { hasAdmin: false, hasAiKey: false };

    const post = new Request('https://studio.example/setup.data', { method: 'POST', body: new FormData() });

    expect(await teamGate(post, env)).toEqual({ user: null });
  });

  it('keeps API calls behind sign-in', async () => {
    const result = await teamGate(new Request('https://studio.example/api/workspace-keys', { method: 'POST' }), env);

    expect('response' in result && result.response.status).toBe(401);
  });

  it('does not touch the database for health checks and files', async () => {
    await teamGate(new Request('https://studio.example/api/health'), env);
    await teamGate(html('/assets/app.js'), env);

    expect(calls.status).toBe(0);
  });

  it('does nothing when team mode is off', async () => {
    expect(await teamGate(html('/'), {})).toEqual({ user: null });
  });

  it('shows pricing, terms and privacy to everyone', async () => {
    for (const path of ['/pricing', '/terms', '/privacy']) {
      expect(await teamGate(html(path), env)).toEqual({ user: null });
    }
  });

  it('lets exactly Stripe’s webhook POST through without a session or our Origin', async () => {
    const stripe = new Request('https://studio.example/api/stripe/webhook', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Stripe-Signature': 't=1,v1=x' },
      body: '{}',
    });

    expect(await teamGate(stripe, env)).toEqual({ user: null });
    expect(calls.status).toBe(0);

    // Anything else on or near that path still needs a session, and other paths still get the Origin check.
    const read = await teamGate(new Request('https://studio.example/api/stripe/webhook'), env);
    expect('response' in read && read.response.status).toBe(401);

    const near = await teamGate(new Request('https://studio.example/api/stripe/webhook/x', { method: 'POST' }), env);
    expect('response' in near && near.response.status).toBe(401);

    const data = await teamGate(new Request('https://studio.example/api/stripe/webhook.data', { method: 'POST' }), env);
    expect('response' in data && data.response.status).toBe(401);

    const foreign = await teamGate(
      new Request('https://studio.example/api/billing/checkout', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', Cookie: 'devr_team_session=session' },
      }),
      env,
    );
    expect('response' in foreign && foreign.response.status).toBe(403);
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  authorizeUrl,
  callbackUrl,
  checkGoogleClaims,
  clearFlowCookie,
  configuredProviders,
  fetchIdentity,
  flowCookie,
  newFlow,
  OAuthError,
  oauthClient,
  openFlow,
  pkceChallenge,
  primaryVerifiedEmail,
  providerEndpoints,
  readFlowCookie,
  sealFlow,
  stateMatches,
  type OAuthFlow,
} from './oauth';
import { hasUsablePassword, unusablePasswordHash, verifyPassword } from './password';

const SECRET = 'test-signing-key';

const env = {
  GOOGLE_CLIENT_ID: 'google-client.apps.example.test',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  GITHUB_OAUTH_CLIENT_ID: 'gh-client',
  GITHUB_OAUTH_CLIENT_SECRET: 'gh-secret',
  PUBLIC_HOST: 'devr.example.com',
};

const request = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe('which providers are offered', () => {
  it('shows a provider only when both its client id and secret are set', () => {
    expect(configuredProviders(env)).toEqual(['google', 'github']);
    expect(configuredProviders({ GOOGLE_CLIENT_ID: 'x' })).toEqual([]);
    expect(configuredProviders({ GITHUB_OAUTH_CLIENT_ID: 'x', GITHUB_OAUTH_CLIENT_SECRET: ' ' })).toEqual([]);
    expect(configuredProviders({ GITHUB_OAUTH_CLIENT_ID: 'x', GITHUB_OAUTH_CLIENT_SECRET: 'y' })).toEqual(['github']);
    expect(oauthClient(env, 'google')).toEqual({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: 'google-secret' });
  });
});

describe('callback address', () => {
  it('comes from PUBLIC_HOST, never from forwarded headers', () => {
    const spoofed = request('http://internal:8788/auth/google', {
      'X-Forwarded-Host': 'evil.example',
      Host: 'evil.example',
      'X-Forwarded-Proto': 'http',
    });

    expect(callbackUrl(env, spoofed, 'google')).toBe('https://devr.example.com/auth/google/callback');
    expect(callbackUrl({ PUBLIC_HOST: 'https://devr.it/' }, spoofed, 'github')).toBe(
      'https://devr.it/auth/github/callback',
    );
  });

  it('allows plain http only for a local PUBLIC_HOST, and otherwise uses the request’s own URL', () => {
    const local = request('http://studio.devr.localhost:5174/auth/google', { 'X-Forwarded-Host': 'evil.example' });

    expect(callbackUrl({ PUBLIC_HOST: 'http://localhost:5300' }, local, 'google')).toBe(
      'http://localhost:5300/auth/google/callback',
    );
    expect(callbackUrl({ PUBLIC_HOST: 'http://devr.it' }, local, 'google')).toBe(
      'https://devr.it/auth/google/callback',
    );
    expect(callbackUrl({}, local, 'google')).toBe('http://studio.devr.localhost:5174/auth/google/callback');
  });
});

describe('fake provider override (local tests only)', () => {
  it('accepts only a loopback http address', () => {
    expect(providerEndpoints({ DEVR_OAUTH_FAKE_PROVIDER: 'http://127.0.0.1:9911' }).googleToken).toBe(
      'http://127.0.0.1:9911/google/token',
    );

    for (const value of ['https://127.0.0.1:9911', 'http://evil.example', 'http://10.0.0.1', 'nonsense']) {
      expect(providerEndpoints({ DEVR_OAUTH_FAKE_PROVIDER: value }).googleToken).toBe(
        'https://oauth2.googleapis.com/token',
      );
    }
  });
});

describe('PKCE', () => {
  it('derives the S256 challenge (RFC 7636 appendix B)', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('starts every flow with fresh random state, verifier and nonce', () => {
    const a = newFlow('google');
    const b = newFlow('google');

    expect(a.state).not.toBe(b.state);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
  });
});

describe('the signed flow cookie', () => {
  const flow = (over: Partial<OAuthFlow> = {}): OAuthFlow => ({
    ...newFlow('github', { returnTo: '/projects?x=1', invite: 'invite-token-abcdefghijklmnop', now: 1_000 }),
    ...over,
  });

  it('round-trips the flow', async () => {
    const original = flow();
    expect(await openFlow(SECRET, await sealFlow(SECRET, original), 2_000)).toEqual(original);
  });

  it('carries the signup intent signed with the rest, and defaults to signing in', async () => {
    const signup = flow({ intent: 'signup' });
    expect((await openFlow(SECRET, await sealFlow(SECRET, signup), 2_000))?.intent).toBe('signup');
    expect(newFlow('google').intent).toBe('signin');
    expect(newFlow('google', { intent: 'anything' }).intent).toBe('signin');
    expect(newFlow('google', { intent: 'signup' }).intent).toBe('signup');
  });

  it('rejects an edited payload, another key, or a missing signature', async () => {
    const sealed = await sealFlow(SECRET, flow());
    const [payload, mac] = sealed.split('.');

    const edited = btoa(atob(payload.replace(/-/g, '+').replace(/_/g, '/')).replace('/projects', '/evilpath'))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    expect(await openFlow(SECRET, `${edited}.${mac}`, 2_000)).toBeNull();
    expect(await openFlow('another-key', sealed, 2_000)).toBeNull();
    expect(await openFlow(SECRET, payload, 2_000)).toBeNull();
    expect(await openFlow(SECRET, `${sealed}.extra`, 2_000)).toBeNull();
    expect(await openFlow(SECRET, undefined)).toBeNull();
  });

  it('expires after ten minutes', async () => {
    const sealed = await sealFlow(SECRET, flow());

    expect(await openFlow(SECRET, sealed, 1_000 + 9 * 60_000)).not.toBeNull();
    expect(await openFlow(SECRET, sealed, 1_000 + 10 * 60_000)).toBeNull();
  });

  it('never carries an unsafe return path or a malformed invite token', () => {
    expect(newFlow('google', { returnTo: '//evil.example' }).returnTo).toBe('/');
    expect(newFlow('google', { invite: '../../x' }).invite).toBeNull();
  });

  it('is HttpOnly, SameSite=Lax and short-lived, with the __Host- prefix over HTTPS', () => {
    const https = request('https://devr.it/auth/google');
    const cookie = flowCookie(https, 'abc.def');

    expect(cookie).toBe('__Host-devr_oauth=abc.def; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure');
    expect(clearFlowCookie(https)).toMatch(/^__Host-devr_oauth=; .*Max-Age=0; Secure$/);
    expect(flowCookie(request('http://localhost:5173/'), 'x')).toBe(
      'devr_oauth=x; Path=/; HttpOnly; SameSite=Lax; Max-Age=600',
    );
  });

  it('over HTTPS reads only the __Host- cookie', () => {
    expect(readFlowCookie(request('https://devr.it/', { Cookie: 'devr_oauth=planted' }))).toBeUndefined();
    expect(readFlowCookie(request('https://devr.it/', { Cookie: 'a=1; __Host-devr_oauth=real.mac' }))).toBe('real.mac');
  });

  it('compares state exactly', () => {
    const current = flow();

    expect(stateMatches(current, current.state)).toBe(true);
    expect(stateMatches(current, `${current.state}x`)).toBe(false);
    expect(stateMatches(current, null)).toBe(false);
  });
});

describe('authorize address', () => {
  it('asks Google for openid email with PKCE, state and nonce', () => {
    const flow = newFlow('google');
    const url = new URL(authorizeUrl(env, oauthClient(env, 'google')!, flow, 'https://devr.it/cb', 'CHALLENGE'));

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: 'https://devr.it/cb',
      response_type: 'code',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: 'CHALLENGE',
      code_challenge_method: 'S256',
    });
  });

  it('asks GitHub for the profile and emails, with state, and no sign-up', () => {
    const flow = newFlow('github');
    const url = new URL(authorizeUrl(env, oauthClient(env, 'github')!, flow, 'https://devr.it/cb', 'C'));

    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('scope')).toBe('read:user user:email');
    expect(url.searchParams.get('state')).toBe(flow.state);
    expect(url.searchParams.get('allow_signup')).toBe('false');
  });
});

describe('Google id_token claims', () => {
  const expected = { clientId: env.GOOGLE_CLIENT_ID, nonce: 'n-1', now: 1_000_000_000 };

  const claims = {
    aud: env.GOOGLE_CLIENT_ID,
    iss: 'https://accounts.google.com',
    exp: String(1_000_000_000 / 1000 + 600),
    nonce: 'n-1',
    sub: '1234567890',
    email: 'Ada@Example.com',
    email_verified: 'true',
    name: 'Ada',
  };

  it('accepts a valid token and normalizes the email', () => {
    expect(checkGoogleClaims(claims, expected)).toEqual({
      subject: '1234567890',
      email: 'ada@example.com',
      name: 'Ada',
    });
    expect(checkGoogleClaims({ ...claims, iss: 'accounts.google.com', email_verified: true }, expected).subject).toBe(
      '1234567890',
    );
  });

  it('rejects another audience, issuer, nonce, an expired token, or an unverified email', () => {
    for (const bad of [
      { aud: 'someone-else' },
      { iss: 'https://evil.example' },
      { nonce: 'other' },
      { exp: String(1_000_000_000 / 1000 - 1) },
      { email_verified: 'false' },
      { email_verified: undefined },
      { email: '' },
    ]) {
      expect(() => checkGoogleClaims({ ...claims, ...bad }, expected)).toThrow(OAuthError);
    }
  });
});

describe('GitHub email', () => {
  it('uses only the primary email, and only when it is verified', () => {
    expect(
      primaryVerifiedEmail([
        { email: 'other@example.com', primary: false, verified: true },
        { email: 'Main@Example.com', primary: true, verified: true },
      ]),
    ).toBe('main@example.com');
    expect(primaryVerifiedEmail([{ email: 'main@example.com', primary: true, verified: false }])).toBeNull();
    expect(primaryVerifiedEmail([{ email: 'verified@example.com', primary: false, verified: true }])).toBeNull();
    expect(primaryVerifiedEmail({ message: 'Bad credentials' })).toBeNull();
  });
});

describe('fetchIdentity (provider calls mocked)', () => {
  const respond = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('Google: exchanges the code with the PKCE verifier, then checks the id_token with tokeninfo', async () => {
    const flow = newFlow('google');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url === 'https://oauth2.googleapis.com/token') {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get('code')).toBe('the-code');
        expect(body.get('code_verifier')).toBe(flow.verifier);
        expect(body.get('client_secret')).toBe('google-secret');
        expect(body.get('redirect_uri')).toBe('https://devr.it/auth/google/callback');

        return respond({ id_token: 'header.payload.sig', access_token: 'at' });
      }

      expect(url).toBe('https://oauth2.googleapis.com/tokeninfo?id_token=header.payload.sig');

      return respond({
        aud: env.GOOGLE_CLIENT_ID,
        iss: 'https://accounts.google.com',
        exp: String(Math.floor(Date.now() / 1000) + 300),
        nonce: flow.nonce,
        sub: 'g-1',
        email: 'ada@example.com',
        email_verified: 'true',
        name: 'Ada Lovelace',
      });
    });

    const identity = await fetchIdentity(
      env,
      oauthClient(env, 'google')!,
      flow,
      'the-code',
      'https://devr.it/auth/google/callback',
      fetchMock as unknown as typeof fetch,
    );

    expect(identity).toEqual({ provider: 'google', subject: 'g-1', email: 'ada@example.com', name: 'Ada Lovelace' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('Google: a token another client asked for is refused', async () => {
    const flow = newFlow('google');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/token')
        ? respond({ id_token: 't' })
        : respond({ aud: 'other', iss: 'accounts.google.com', exp: '9999999999', nonce: flow.nonce }),
    );

    await expect(
      fetchIdentity(env, oauthClient(env, 'google')!, flow, 'c', 'x', fetchMock as unknown as typeof fetch),
    ).rejects.toThrow(OAuthError);
  });

  it('GitHub: reads the user and the primary verified email', async () => {
    const flow = newFlow('github');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url === 'https://github.com/login/oauth/access_token') {
        expect(new URLSearchParams(String(init?.body)).get('code_verifier')).toBe(flow.verifier);
        return respond({ access_token: 'gho_x', token_type: 'bearer' });
      }

      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer gho_x');

      if (url === 'https://api.github.com/user') {
        return respond({ id: 4242, login: 'ada', name: null });
      }

      return respond([
        { email: 'ada@users.noreply.example.com', primary: false, verified: true },
        { email: 'ada@example.com', primary: true, verified: true },
      ]);
    });

    const identity = await fetchIdentity(
      env,
      oauthClient(env, 'github')!,
      flow,
      'c',
      'https://devr.it/auth/github/callback',
      fetchMock as unknown as typeof fetch,
    );

    expect(identity).toEqual({ provider: 'github', subject: '4242', email: 'ada@example.com', name: 'ada' });
  });

  it('GitHub: no verified primary email means no sign-in', async () => {
    const flow = newFlow('github');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes('access_token')) {
        return respond({ access_token: 't' });
      }

      return url.endsWith('/user')
        ? respond({ id: 1, login: 'x' })
        : respond([{ email: 'x@example.com', primary: true, verified: false }]);
    });

    await expect(
      fetchIdentity(env, oauthClient(env, 'github')!, flow, 'c', 'x', fetchMock as unknown as typeof fetch),
    ).rejects.toThrow(/verified primary email/);
  });

  it('a failed code exchange is an OAuthError with no provider detail shown to the person', async () => {
    const flow = newFlow('github');
    const fetchMock = vi.fn(async () => respond({ error: 'bad_verification_code' }, 200));

    const error = await fetchIdentity(
      env,
      oauthClient(env, 'github')!,
      flow,
      'c',
      'x',
      fetchMock as unknown as typeof fetch,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(OAuthError);
    expect((error as OAuthError).message).not.toMatch(/bad_verification_code/);
    expect((error as OAuthError).detail).toMatch(/bad_verification_code/);
  });
});

describe('accounts without a password', () => {
  it('get a stored value no password can match', async () => {
    const stored = unusablePasswordHash();

    expect(hasUsablePassword(stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
    expect(await verifyPassword(stored, stored)).toBe(false);
    expect(unusablePasswordHash()).not.toBe(stored);
    expect(hasUsablePassword('pbkdf2$100000$a$b')).toBe(true);
    expect(hasUsablePassword(null)).toBe(false);
  });
});

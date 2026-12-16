import { isHttps } from './auth';
import { constantTimeEqual, randomToken } from './password';
import { normalizeEmail } from './sql';
import { isOAuthProvider, parseIntent, safeReturnPath, type OAuthIntent, type OAuthProvider } from '~/lib/team/oauth';

/*
 * The provider half of "Continue with Google / GitHub", written by hand with
 * plain fetch:
 *
 *  - Google: OpenID Connect authorization code flow with PKCE (S256), state
 *    and nonce. The id_token comes straight from Google's token endpoint over
 *    TLS and is then checked with Google's tokeninfo endpoint: audience is our
 *    client id, issuer is Google, not expired, nonce matches, email verified.
 *  - GitHub: OAuth web flow with state (and PKCE, which GitHub accepts). The
 *    email is the account's primary email, and only when GitHub marks it
 *    verified (from /user/emails).
 *
 * Between the start and the callback, the browser holds a short-lived signed
 * cookie (HttpOnly, SameSite=Lax, 10 minutes) with the state, the PKCE
 * verifier, the nonce, where to return and the invitation token, if any. It is
 * signed with HMAC-SHA256 under a key kept in the database (see
 * oauth-signin.ts), so it cannot be forged or edited.
 *
 * The callback address is built from PUBLIC_HOST (or, without it, this
 * request's own URL), never from forwarded headers.
 */

export const OAUTH_FLOW_MINUTES = 10;

export const OAUTH_ENV_VARS: Record<OAuthProvider, { id: string; secret: string }> = {
  google: { id: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET' },
  github: { id: 'GITHUB_OAUTH_CLIENT_ID', secret: 'GITHUB_OAUTH_CLIENT_SECRET' },
};

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The provider's client id and secret, or null when either is missing (its button is hidden). */
export function oauthClient(env: Record<string, unknown>, provider: OAuthProvider): OAuthClient | null {
  const names = OAUTH_ENV_VARS[provider];
  const clientId = text(env[names.id]);
  const clientSecret = text(env[names.secret]);

  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Providers whose client id and secret are both set, in display order. */
export function configuredProviders(env: Record<string, unknown>): OAuthProvider[] {
  return (['google', 'github'] as const).filter((provider) => oauthClient(env, provider) !== null);
}

/* ---------- addresses ---------- */

export interface ProviderEndpoints {
  googleAuthorize: string;
  googleToken: string;
  googleTokenInfo: string;
  githubAuthorize: string;
  githubToken: string;
  githubApi: string;
}

const REAL_ENDPOINTS: ProviderEndpoints = Object.freeze({
  googleAuthorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  googleToken: 'https://oauth2.googleapis.com/token',
  googleTokenInfo: 'https://oauth2.googleapis.com/tokeninfo',
  githubAuthorize: 'https://github.com/login/oauth/authorize',
  githubToken: 'https://github.com/login/oauth/access_token',
  githubApi: 'https://api.github.com',
});

const isLoopback = (hostname: string) =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');

/**
 * The providers' real addresses. For end-to-end tests on a developer machine,
 * DEVR_OAUTH_FAKE_PROVIDER may point every call at a local fake provider, but
 * only at a loopback address (http://127.0.0.1:<port>); anything else is ignored.
 */
export function providerEndpoints(env: Record<string, unknown>): ProviderEndpoints {
  const fake = text(env.DEVR_OAUTH_FAKE_PROVIDER);

  if (!fake) {
    return REAL_ENDPOINTS;
  }

  try {
    const url = new URL(fake);

    if (url.protocol !== 'http:' || !isLoopback(url.hostname)) {
      return REAL_ENDPOINTS;
    }

    const base = url.origin;

    return {
      googleAuthorize: `${base}/google/authorize`,
      googleToken: `${base}/google/token`,
      googleTokenInfo: `${base}/google/tokeninfo`,
      githubAuthorize: `${base}/github/authorize`,
      githubToken: `${base}/github/token`,
      githubApi: `${base}/github/api`,
    };
  } catch {
    return REAL_ENDPOINTS;
  }
}

/**
 * This server's public origin, for the callback address: PUBLIC_HOST
 * ("devr.it" → https://devr.it; plain http only for a local address), else
 * the request's own URL. Forwarded headers are never consulted.
 */
export function publicOrigin(env: Record<string, unknown>, request: Request): string {
  const configured = text(env.PUBLIC_HOST);

  if (configured) {
    try {
      const url = new URL(configured.includes('://') ? configured : `https://${configured}`);

      if (url.protocol === 'http:' && isLoopback(url.hostname)) {
        return url.origin;
      }

      return `https://${url.host}`;
    } catch {
      // fall through to the request's own address
    }
  }

  return new URL(request.url).origin;
}

export function callbackUrl(env: Record<string, unknown>, request: Request, provider: OAuthProvider): string {
  return `${publicOrigin(env, request)}/auth/${provider}/callback`;
}

/* ---------- PKCE, state and nonce ---------- */

function base64Url(bytes: Uint8Array): string {
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** The S256 code challenge for a PKCE verifier (RFC 7636). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/* ---------- the signed flow cookie ---------- */

export interface OAuthFlow {
  provider: OAuthProvider;
  state: string;
  verifier: string;
  nonce: string;
  returnTo: string;
  invite: string | null;

  /** Started from /signup ("signup") or the sign-in page ("signin"). Signed with the rest. */
  intent: OAuthIntent;

  /** Milliseconds since the epoch. */
  expiresAt: number;
}

/** An invitation token as randomToken() makes them. */
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

export function newFlow(
  provider: OAuthProvider,
  options: { returnTo?: unknown; invite?: string | null; intent?: unknown; now?: number } = {},
): OAuthFlow {
  return {
    provider,
    state: randomToken(),
    verifier: randomToken(),
    nonce: randomToken(),
    returnTo: safeReturnPath(options.returnTo),
    invite: options.invite && TOKEN.test(options.invite) ? options.invite : null,
    intent: parseIntent(options.intent),
    expiresAt: (options.now ?? Date.now()) + OAUTH_FLOW_MINUTES * 60_000,
  };
}

async function hmac(secret: string, payload: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`devr/oauth-flow/${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
}

/** "<payload>.<signature>", both base64url. */
export async function sealFlow(secret: string, flow: OAuthFlow): Promise<string> {
  const payload = base64Url(
    new TextEncoder().encode(
      JSON.stringify({
        p: flow.provider,
        s: flow.state,
        v: flow.verifier,
        n: flow.nonce,
        r: flow.returnTo,
        i: flow.invite,
        t: flow.intent,
        e: flow.expiresAt,
      }),
    ),
  );

  return `${payload}.${base64Url(await hmac(secret, payload))}`;
}

/** The flow, or null when the value is missing, edited, signed with another key or expired. */
export async function openFlow(secret: string, value: string | undefined, now = Date.now()): Promise<OAuthFlow | null> {
  if (!value || value.length > 4096) {
    return null;
  }

  const [payload, mac, extra] = value.split('.');

  if (!payload || !mac || extra !== undefined) {
    return null;
  }

  if (!constantTimeEqual(fromBase64Url(mac), await hmac(secret, payload))) {
    return null;
  }

  try {
    const raw = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as Record<string, unknown>;

    const flow: OAuthFlow = {
      provider: raw.p as OAuthProvider,
      state: String(raw.s ?? ''),
      verifier: String(raw.v ?? ''),
      nonce: String(raw.n ?? ''),
      returnTo: safeReturnPath(raw.r),
      invite: typeof raw.i === 'string' && TOKEN.test(raw.i) ? raw.i : null,
      intent: parseIntent(raw.t),
      expiresAt: Number(raw.e),
    };

    if (!isOAuthProvider(flow.provider) || !flow.state || !flow.verifier || !flow.nonce) {
      return null;
    }

    if (!Number.isFinite(flow.expiresAt) || flow.expiresAt <= now) {
      return null;
    }

    return flow;
  } catch {
    return null;
  }
}

/** Compares the state the provider sent back with the one in the cookie, in constant time. */
export function stateMatches(flow: OAuthFlow, returned: string | null): boolean {
  if (!returned) {
    return false;
  }

  const encoder = new TextEncoder();

  return constantTimeEqual(encoder.encode(flow.state), encoder.encode(returned));
}

/*
 * Over HTTPS the cookie carries the __Host- prefix (this exact address only, like the session
 * cookie); plain-HTTP installs (localhost) cannot use the prefix.
 */
export const FLOW_COOKIE = 'devr_oauth';
export const SECURE_FLOW_COOKIE = '__Host-devr_oauth';

const flowCookieName = (request: Request) => (isHttps(request) ? SECURE_FLOW_COOKIE : FLOW_COOKIE);

export function flowCookie(request: Request, sealed: string): string {
  const parts = [
    `${flowCookieName(request)}=${sealed}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${OAUTH_FLOW_MINUTES * 60}`,
  ];

  if (isHttps(request)) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

export function clearFlowCookie(request: Request): string {
  const parts = [`${flowCookieName(request)}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];

  if (isHttps(request)) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

export function readFlowCookie(request: Request): string | undefined {
  const wanted = flowCookieName(request);

  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');

    if (name === wanted) {
      return rest.join('=');
    }
  }

  return undefined;
}

/* ---------- talking to the providers ---------- */

export interface ProviderIdentity {
  provider: OAuthProvider;

  /** The provider's stable id for the account (Google "sub", GitHub numeric id). */
  subject: string;

  /** Verified by the provider; normalized. */
  email: string;
  name: string;
}

/** A failure to show the person; `detail` is for the server log only. */
export class OAuthError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

const UNAVAILABLE = 'The sign-in could not be completed. Try again.';

export function authorizeUrl(
  env: Record<string, unknown>,
  client: OAuthClient,
  flow: OAuthFlow,
  redirectUri: string,
  challenge: string,
): string {
  const endpoints = providerEndpoints(env);

  if (flow.provider === 'google') {
    const url = new URL(endpoints.googleAuthorize);
    url.search = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();

    return url.toString();
  }

  const url = new URL(endpoints.githubAuthorize);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    scope: 'read:user user:email',
    state: flow.state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    allow_signup: 'false',
  }).toString();

  return url.toString();
}

type Fetch = typeof fetch;

async function json(response: Response): Promise<Record<string, unknown>> {
  const body = (await response.json().catch(() => null)) as unknown;
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

/** Checks the claims Google's tokeninfo endpoint returned for the id_token. Exported for tests. */
export function checkGoogleClaims(
  claims: Record<string, unknown>,
  expected: { clientId: string; nonce: string; now?: number },
): { subject: string; email: string; name: string } {
  const now = Math.floor((expected.now ?? Date.now()) / 1000);
  const exp = Number(claims.exp);

  if (claims.aud !== expected.clientId) {
    throw new OAuthError(UNAVAILABLE, 'id_token audience is not this client');
  }

  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.has(claims.iss)) {
    throw new OAuthError(UNAVAILABLE, 'id_token issuer is not Google');
  }

  if (!Number.isFinite(exp) || exp <= now) {
    throw new OAuthError(UNAVAILABLE, 'id_token expired');
  }

  if (typeof claims.nonce !== 'string' || claims.nonce !== expected.nonce) {
    throw new OAuthError(UNAVAILABLE, 'id_token nonce does not match');
  }

  const subject = typeof claims.sub === 'string' ? claims.sub : '';
  const email = normalizeEmail(claims.email);

  if (!subject || !email) {
    throw new OAuthError('Google did not share an email address for this account.', 'no sub or email');
  }

  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw new OAuthError(`Google has not verified ${email} yet. Verify it with Google, then try again.`);
  }

  return { subject, email, name: typeof claims.name === 'string' ? claims.name.trim().slice(0, 80) : '' };
}

/** Picks the primary email, and only when it is verified. Exported for tests. */
export function primaryVerifiedEmail(emails: unknown): string | null {
  if (!Array.isArray(emails)) {
    return null;
  }

  const primary = emails.find(
    (entry): entry is { email: string; primary: boolean; verified: boolean } =>
      !!entry && typeof entry === 'object' && (entry as { primary?: unknown }).primary === true,
  );

  if (!primary || primary.verified !== true || typeof primary.email !== 'string') {
    return null;
  }

  return normalizeEmail(primary.email) || null;
}

async function googleIdentity(
  env: Record<string, unknown>,
  client: OAuthClient,
  flow: OAuthFlow,
  code: string,
  redirectUri: string,
  fetchImpl: Fetch,
): Promise<ProviderIdentity> {
  const endpoints = providerEndpoints(env);

  const tokenResponse = await fetchImpl(endpoints.googleToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: flow.verifier,
    }).toString(),
  });

  const token = await json(tokenResponse);

  if (!tokenResponse.ok || typeof token.id_token !== 'string') {
    throw new OAuthError(UNAVAILABLE, `Google token exchange failed (${tokenResponse.status} ${token.error ?? ''})`);
  }

  const infoUrl = new URL(endpoints.googleTokenInfo);
  infoUrl.searchParams.set('id_token', token.id_token);

  const infoResponse = await fetchImpl(infoUrl.toString(), { headers: { Accept: 'application/json' } });

  if (!infoResponse.ok) {
    throw new OAuthError(UNAVAILABLE, `Google tokeninfo refused the id_token (${infoResponse.status})`);
  }

  const claims = checkGoogleClaims(await json(infoResponse), { clientId: client.clientId, nonce: flow.nonce });

  return { provider: 'google', ...claims };
}

async function githubIdentity(
  env: Record<string, unknown>,
  client: OAuthClient,
  flow: OAuthFlow,
  code: string,
  redirectUri: string,
  fetchImpl: Fetch,
): Promise<ProviderIdentity> {
  const endpoints = providerEndpoints(env);

  const tokenResponse = await fetchImpl(endpoints.githubToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: redirectUri,
      code_verifier: flow.verifier,
    }).toString(),
  });

  const token = await json(tokenResponse);

  if (!tokenResponse.ok || typeof token.access_token !== 'string') {
    throw new OAuthError(UNAVAILABLE, `GitHub token exchange failed (${tokenResponse.status} ${token.error ?? ''})`);
  }

  const headers = {
    Authorization: `Bearer ${token.access_token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Devr-sign-in',
  };

  const [userResponse, emailsResponse] = await Promise.all([
    fetchImpl(`${endpoints.githubApi}/user`, { headers }),
    fetchImpl(`${endpoints.githubApi}/user/emails`, { headers }),
  ]);

  if (!userResponse.ok || !emailsResponse.ok) {
    throw new OAuthError(
      UNAVAILABLE,
      `GitHub profile request failed (${userResponse.status}/${emailsResponse.status})`,
    );
  }

  const user = await json(userResponse);
  const subject = typeof user.id === 'number' || typeof user.id === 'string' ? String(user.id) : '';

  if (!/^\d+$/.test(subject)) {
    throw new OAuthError(UNAVAILABLE, 'GitHub user has no id');
  }

  const email = primaryVerifiedEmail(await emailsResponse.json().catch(() => null));

  if (!email) {
    throw new OAuthError(
      'Your GitHub account has no verified primary email. Verify one in GitHub’s email settings, then try again.',
    );
  }

  const name = typeof user.name === 'string' && user.name.trim() ? user.name : String(user.login ?? '');

  return { provider: 'github', subject, email, name: name.trim().slice(0, 80) };
}

/** Exchanges the code and returns who signed in, with a verified email. */
export function fetchIdentity(
  env: Record<string, unknown>,
  client: OAuthClient,
  flow: OAuthFlow,
  code: string,
  redirectUri: string,
  fetchImpl: Fetch = fetch,
): Promise<ProviderIdentity> {
  return flow.provider === 'google'
    ? googleIdentity(env, client, flow, code, redirectUri, fetchImpl)
    : githubIdentity(env, client, flow, code, redirectUri, fetchImpl);
}

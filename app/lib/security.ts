import { cloudExtension } from '@devr/cloud/extension';
import type * as router from 'react-router';

/*
 * A guard for API routes: who may call (origin and method), how often (per
 * client address), the security headers every answer carries, and how a
 * failure becomes a response without leaking internals.
 */

type RouteArgs = router.ActionFunctionArgs | router.LoaderFunctionArgs;

/** At most `max` requests per client and path within `windowMs`. */
type Budget = { windowMs: number; max: number };

type RateVerdict = { allowed: boolean; resetTime?: number; unavailable?: boolean };

const MINUTE = 60_000;

/** The verdict for a request inside its budget (shared, never mutated). */
const WITHIN_BUDGET: RateVerdict = Object.freeze({ allowed: true });

const isDevelopment = () => process.env.NODE_ENV === 'development';

/** The first rule whose prefix matches the path wins; the last one covers every other API route. */
const BUDGETS: ReadonlyArray<readonly [prefix: string, budget: Budget]> = [
  ['/api/chat', { max: 60, windowMs: MINUTE }],
  ['/api/github-', { max: 30, windowMs: MINUTE }],

  // The Cloud code's own budgets (signed callbacks that arrive in bursts).
  ...cloudExtension.rateBudgets,

  // Each read downloads up to 20 MB from GitHub; solo mode has no sign-in in front of it.
  ['/api/hub/skill-pack', { max: 20, windowMs: 15 * MINUTE }],
  ['/api/', { max: 100, windowMs: 15 * MINUTE }],
];

/** Live windows per `${client}:${path}`; swept of expired ones once the map grows. */
const windows = new Map<string, { count: number; resetAt: number }>();
const SWEEP_ABOVE = 200;

const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

const budgetFor = (path: string) => BUDGETS.find(([prefix]) => path.startsWith(prefix))?.[1];

function sweepExpired(at: number) {
  if (windows.size > SWEEP_ABOVE) {
    windows.forEach((entry, key) => entry.resetAt <= at && windows.delete(key));
  }
}

/** Counts this request against its client's limit; `unavailable` when the client address cannot be trusted. */
export function checkRateLimit(request: Request, path: string, context?: unknown): RateVerdict {
  const client = getTrustedClientIP(request, context);

  if (!client) {
    return { unavailable: true, allowed: false };
  }

  const budget = budgetFor(path);

  if (budget === undefined) {
    return WITHIN_BUDGET;
  }

  const at = Date.now();
  sweepExpired(at);

  const key = `${client}:${path}`;
  const open = windows.get(key);
  const window = open && open.resetAt > at ? open : { count: 0, resetAt: at + budget.windowMs };

  if (window.count >= budget.max) {
    return { allowed: false, resetTime: window.resetAt };
  }

  window.count++;
  windows.set(key, window);

  return WITHIN_BUDGET;
}

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;

/** A single, well-formed IPv4 or IPv6 address, or nothing. */
function cleanAddress(raw: string | null | undefined): string | undefined {
  const candidate = raw?.trim();

  if (!candidate || candidate.includes(',')) {
    return undefined;
  }

  if (IPV4.test(candidate)) {
    const octetsOk = candidate.split('.').every((octet) => Number(octet) <= 255);
    return octetsOk ? candidate : undefined;
  }

  try {
    // The URL parser validates (and normalises) IPv6; strip the brackets it adds.
    return new URL(`http://[${candidate}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
}

/**
 * The caller's address, only from sources a caller cannot forge: the server
 * adapter, Cloudflare's own header on Workers, or x-real-ip when whoever runs
 * the server says a proxy overwrites it.
 */
export function getTrustedClientIP(req: Request, hostContext?: unknown): string | undefined {
  const host = hostContext as { clientAddress?: string; cloudflare?: { ctx?: { waitUntil?: unknown } } } | undefined;

  if (host?.clientAddress) {
    return cleanAddress(host.clientAddress);
  }

  const onWorkers = typeof host?.cloudflare?.ctx?.waitUntil === 'function';

  if (onWorkers) {
    return cleanAddress(req.headers.get('cf-connecting-ip'));
  }

  const proxyHeader = process.env.BUG_REPORT_TRUSTED_IP_HEADER;

  return proxyHeader === 'x-real-ip' ? cleanAddress(req.headers.get(proxyHeader)) : undefined;
}

function originOf(value: string | null | undefined): string | undefined {
  if (!value || value === 'null') {
    return undefined;
  }

  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

/** The request's origin when it may call this API: the app itself, or the configured public URL. */
function permittedOrigin(request: Request): string | undefined {
  const origin = originOf(request.headers.get('origin'));

  if (!origin) {
    return undefined;
  }

  const trusted = new Set([new URL(request.url).origin, originOf(process.env.VITE_PUBLIC_APP_URL)]);

  if (isDevelopment()) {
    DEV_ORIGINS.forEach((dev) => trusted.add(dev));
  }

  return trusted.has(origin) ? origin : undefined;
}

/** Content-Security-Policy directives for API answers. */
const CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'self'"],
  'script-src': ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'https:', 'blob:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': ["'self'", 'https://api.github.com'],
  'frame-src': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
};

const CONTENT_SECURITY_POLICY = Object.entries(CSP_DIRECTIVES)
  .map(([directive, sources]) => [directive, ...sources].join(' '))
  .join('; ');

/** Headers every API answer carries, as [name, value]. */
const HARDENING_HEADERS: Array<[string, string]> = [
  ['X-Frame-Options', 'DENY'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-XSS-Protection', '1; mode=block'],
  ['Content-Security-Policy', CONTENT_SECURITY_POLICY],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', ['camera', 'microphone', 'geolocation', 'payment'].map((f) => `${f}=()`).join(', ')],
];

const HSTS = ['max-age=31536000', 'includeSubDomains', 'preload'].join('; ');

function corsHeaders(origin: string): Array<[string, string]> {
  return [
    ['Access-Control-Allow-Origin', origin],
    ['Access-Control-Allow-Credentials', 'true'],
    ['Access-Control-Allow-Methods', CORS_METHODS.join(', ')],
    ['Access-Control-Allow-Headers', ['Content-Type', 'Authorization', 'X-Requested-With'].join(', ')],
    ['Access-Control-Expose-Headers', ['Retry-After', 'X-RateLimit-Reset'].join(', ')],
    ['Access-Control-Max-Age', String(10 * 60)],
  ];
}

/** Headers for every API answer, plus CORS headers when the caller's origin is permitted. */
export function createSecurityHeaders(request?: Request): Record<string, string> {
  const pairs = [...HARDENING_HEADERS];

  if (process.env.NODE_ENV === 'production') {
    pairs.push(['Strict-Transport-Security', HSTS]);
  }

  if (request?.headers.has('origin')) {
    pairs.push(['Vary', 'Origin']);
  }

  const origin = request ? permittedOrigin(request) : undefined;

  if (origin) {
    pairs.push(...corsHeaders(origin));
  }

  return Object.fromEntries(pairs);
}

/** Adds `value` to a Vary list unless it (or `*`) is already there. */
function mergeVary(current: string | null, value: string): string | undefined {
  const listed = (current ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const covered = listed.some((item) => item === '*' || item.toLowerCase() === value.toLowerCase());

  return covered ? undefined : [...listed, value].join(', ');
}

/** Adds the security headers to a response, keeping what it already says in Vary. */
function secured(response: Response, request: Request): Response {
  const merged = new Headers(response.headers);

  for (const [name, value] of Object.entries(createSecurityHeaders(request))) {
    if (name === 'Vary') {
      const vary = mergeVary(merged.get('Vary'), value);

      if (vary) {
        merged.set('Vary', vary);
      }
    } else {
      merged.set(name, value);
    }
  }

  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
}

function plain(request: Request, status: number, text: string, extra: Record<string, string> = {}) {
  return new Response(text, { status, headers: { ...createSecurityHeaders(request), ...extra } });
}

/** A typed API error (any subclass): a numeric status and an object body meant for the client. */
function isApiError(thrown: unknown): thrown is { status: number; body: object } {
  if (!thrown || typeof thrown !== 'object') {
    return false;
  }

  const { status, body } = thrown as { status?: unknown; body?: unknown };

  return typeof status === 'number' && !!body && typeof body === 'object';
}

type GuardOptions = {
  rateLimit?: boolean;
  allowedMethods?: string[];

  /** Only for a route that authenticates every request itself (a signed callback): skip the Origin check. */
  signedRequestsOnly?: boolean;
};

/** The refusal for a request over its rate budget (or when the budget cannot be applied). */
function rateRefusal(request: Request, verdict: RateVerdict): Response | undefined {
  if (verdict.unavailable) {
    return plain(request, 503, 'Rate limiting requires trusted client IP configuration');
  }

  if (verdict.allowed) {
    return undefined;
  }

  const resetAt = verdict.resetTime ?? Date.now();
  const waitSeconds = Math.max(0, Math.ceil((resetAt - Date.now()) / 1000));

  return plain(request, 429, 'Rate limit exceeded', {
    'Retry-After': String(waitSeconds),
    'X-RateLimit-Reset': String(resetAt),
  });
}

/** What a failed handler answers: its own Response, a typed API error, or a generic 500. */
function failureResponse(thrown: unknown): Response {
  // A thrown Response is the route's own answer; check it before the API-error shape, which it also matches.
  if (thrown instanceof Response) {
    return thrown;
  }

  if (isApiError(thrown)) {
    return Response.json(thrown.body, { status: thrown.status });
  }

  console.error('API route failed:', thrown);

  const detailed = isDevelopment() && thrown instanceof Error;
  const message = detailed ? thrown.message : 'An unexpected error occurred';

  return Response.json({ error: true, message }, { status: 500 });
}

/** Wraps a route: origin, method and rate checks first, then the handler, then headers and safe errors. */
export function withSecurity<T extends (args: RouteArgs) => Promise<Response>>(handler: T, options: GuardOptions = {}) {
  return async (args: RouteArgs): Promise<Response> => {
    const request = args.request;

    const originAllowed =
      options.signedRequestsOnly || !request.headers.has('origin') || permittedOrigin(request) !== undefined;

    const preflight = request.method === 'OPTIONS';

    if (preflight) {
      const asked = request.headers.get('access-control-request-method');
      const preflightOk = originAllowed && (!asked || CORS_METHODS.includes(asked));

      return new Response(null, { status: preflightOk ? 204 : 403, headers: createSecurityHeaders(request) });
    }

    if (!originAllowed) {
      return plain(request, 403, 'Origin not allowed');
    }

    const methods = options.allowedMethods;

    if (methods && !methods.includes(request.method)) {
      return plain(request, 405, 'Method not allowed');
    }

    if (options.rateLimit ?? true) {
      const refusal = rateRefusal(request, checkRateLimit(request, new URL(request.url).pathname, args.context));

      if (refusal) {
        return refusal;
      }
    }

    let answer: Response;

    try {
      answer = await handler(args);
    } catch (thrown) {
      answer = failureResponse(thrown);
    }

    return secured(answer, request);
  };
}

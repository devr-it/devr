import * as fc from 'fast-check';
import { it, expect, describe, vi, afterEach as after } from 'vitest';
import * as guard from './security';

/*
 * The limiter keeps its windows in module state for the life of the process,
 * so every test that counts requests draws a client address nobody else uses.
 */
let clientNo = 0;

const nextClient = () => {
  clientNo += 1;
  return ['10', '77', String(Math.floor(clientNo / 200)), String((clientNo % 200) + 1)].join('.');
};

const HOST = 'https://studio.example';

type Opts = Parameters<typeof guard.withSecurity>[1];

interface Shot {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  context?: unknown;
  options?: Opts;
}

/** Runs `handler` behind withSecurity for one request. */
function through(handler: () => Response | Promise<Response>, shot: Shot = {}) {
  const wrapped = guard.withSecurity(async () => handler(), shot.options);

  const req = new Request(HOST + (shot.path ?? '/api/things'), {
    method: shot.method ?? 'POST',
    headers: shot.headers,
  });

  return wrapped({ request: req, context: shot.context ?? { clientAddress: nextClient() }, params: {} } as never);
}

const bare = (headers: Record<string, string> = {}) => new Request(`${HOST}/api/q`, { headers });
const at = (path: string) => new Request(HOST + path);
const setNodeEnv = (mode: string) => vi.stubEnv('NODE_ENV', mode);
const silenceErrors = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

after(() => {
  vi.unstubAllEnvs().useRealTimers().restoreAllMocks();
});

describe('getTrustedClientIP', () => {
  it('takes the server adapter address over any header', () => {
    expect(guard.getTrustedClientIP(bare({ 'x-real-ip': '8.8.4.4' }), { clientAddress: '192.0.2.10' })).toBe(
      '192.0.2.10',
    );
  });

  it('reads cf-connecting-ip on Workers only', () => {
    const req = bare({ 'cf-connecting-ip': '198.51.100.3' });

    expect(guard.getTrustedClientIP(req, { cloudflare: { ctx: { waitUntil: () => undefined } } })).toBe('198.51.100.3');
    expect(guard.getTrustedClientIP(req, { cloudflare: { ctx: {} } })).toBeUndefined();
    expect(guard.getTrustedClientIP(req)).toBeUndefined();
  });

  it('uses x-real-ip only after the server is told to trust it', () => {
    const req = bare({ 'x-real-ip': '203.0.113.50' });

    expect(guard.getTrustedClientIP(req)).toBeUndefined();
    vi.stubEnv('BUG_REPORT_TRUSTED_IP_HEADER', 'x-real-ip');
    expect(guard.getTrustedClientIP(req)).toBe('203.0.113.50');
  });

  it('ignores an opt-in naming a different header', () => {
    vi.stubEnv('BUG_REPORT_TRUSTED_IP_HEADER', 'x-forwarded-for');

    expect(guard.getTrustedClientIP(bare({ 'x-forwarded-for': '203.0.113.51' }))).toBeUndefined();
  });

  it('never believes x-forwarded-for', () => {
    expect(guard.getTrustedClientIP(bare({ 'x-forwarded-for': '203.0.113.52' }))).toBeUndefined();
  });

  it.each([
    ['\t192.0.2.200  ', '192.0.2.200'],
    ['300.2.2.2', undefined],
    ['192.0.2.1,192.0.2.2', undefined],
    ['localhost', undefined],
    ['FE80::A', 'fe80::a'],
    ['   ', undefined],
    ['::1', '::1'],
  ])('normalises adapter address %j to %j', (raw, cleaned) => {
    expect(guard.getTrustedClientIP(bare(), { clientAddress: raw })).toBe(cleaned);
  });

  it('returns any valid dotted quad as given', () => {
    fc.assert(
      fc.property(fc.ipV4(), (addr) => {
        expect(guard.getTrustedClientIP(bare(), { clientAddress: addr })).toBe(addr);
      }),
    );
  });
});

describe('rate budget (checkRateLimit)', () => {
  it('is unavailable without a trusted address, even with forwarding headers', () => {
    const req = new Request(`${HOST}/api/chat`, {
      headers: { 'x-forwarded-for': '192.0.2.9', 'x-real-ip': '192.0.2.9' },
    });

    expect(guard.checkRateLimit(req, '/api/chat')).toEqual({ allowed: false, unavailable: true });
  });

  it('never limits non-API paths', () => {
    const ctx = { clientAddress: nextClient() };

    for (let n = 0; n < 130; n += 1) {
      expect(guard.checkRateLimit(at('/projects'), '/projects', ctx)).toEqual({ allowed: true });
    }
  });

  it.each([
    ['/api/github-branches', 30],
    ['/api/chat', 60],
    ['/api/models', 100],
    ['/api/hub/skill-pack', 20],
  ])('lets %s through %i times, then refuses with a future reset time', (path, budget) => {
    const ctx = { clientAddress: nextClient() };

    for (let n = 0; n < budget; n += 1) {
      expect(guard.checkRateLimit(at(path), path, ctx).allowed).toBe(true);
    }

    const verdict = guard.checkRateLimit(at(path), path, ctx);
    expect(verdict.allowed).toBe(false);
    expect(verdict.resetTime).toBeGreaterThan(Date.now());
  });

  it('keeps separate counts per client and per path', () => {
    const one = { clientAddress: nextClient() };
    const two = { clientAddress: nextClient() };
    const p1 = '/api/github-user';
    const p2 = '/api/github-orgs';

    for (let n = 0; n < 30; n += 1) {
      guard.checkRateLimit(at(p1), p1, one);
    }

    expect(guard.checkRateLimit(at(p1), p1, one).allowed).toBe(false);
    expect(guard.checkRateLimit(at(p1), p1, two).allowed).toBe(true);
    expect(guard.checkRateLimit(at(p2), p2, one).allowed).toBe(true);
  });

  it('starts a fresh window after the previous one ends', () => {
    vi.useFakeTimers({ now: new Date('2027-03-04T05:06:07Z') });

    const ctx = { clientAddress: nextClient() };
    const path = '/api/chat';

    for (let n = 0; n < 60; n += 1) {
      guard.checkRateLimit(at(path), path, ctx);
    }

    expect(guard.checkRateLimit(at(path), path, ctx).resetTime).toBe(Date.now() + 60_000);

    vi.advanceTimersByTime(60_000);
    expect(guard.checkRateLimit(at(path), path, ctx).allowed).toBe(true);
  });
});

describe('header set (createSecurityHeaders)', () => {
  it('always includes the hardening set and no CORS or Vary without a request', () => {
    const h = guard.createSecurityHeaders();

    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Content-Security-Policy']).toMatch(/default-src 'self'/);
    expect(h['Content-Security-Policy']).toMatch(/frame-src 'none'/);
    expect(h['Permissions-Policy']).toMatch(/microphone=\(\)/);
    expect('Vary' in h).toBe(false);
    expect('Access-Control-Allow-Origin' in h).toBe(false);
  });

  it('adds Strict-Transport-Security in production only', () => {
    expect(guard.createSecurityHeaders()['Strict-Transport-Security']).toBeUndefined();

    setNodeEnv('production');
    expect(guard.createSecurityHeaders()['Strict-Transport-Security']).toMatch(/^max-age=31536000/);
  });

  it('varies on Origin and allows the app’s own origin with credentials', () => {
    const h = guard.createSecurityHeaders(bare({ Origin: HOST }));

    expect(h.Vary).toBe('Origin');
    expect(h['Access-Control-Allow-Origin']).toBe(HOST);
    expect(h['Access-Control-Allow-Credentials']).toBe('true');
    expect(h['Access-Control-Allow-Methods'].split(', ')).toContain('PATCH');
  });

  it('allows the origin of the configured public URL', () => {
    vi.stubEnv('VITE_PUBLIC_APP_URL', 'https://public.example/workspace/app');

    const h = guard.createSecurityHeaders(bare({ Origin: 'https://public.example' }));
    expect(h['Access-Control-Allow-Origin']).toBe('https://public.example');
  });

  it('allows the local dev server origins only in development', () => {
    for (const devOrigin of ['http://localhost:5173', 'http://127.0.0.1:5173']) {
      setNodeEnv('test');
      expect(guard.createSecurityHeaders(bare({ Origin: devOrigin }))['Access-Control-Allow-Origin']).toBeUndefined();

      setNodeEnv('development');
      expect(guard.createSecurityHeaders(bare({ Origin: devOrigin }))['Access-Control-Allow-Origin']).toBe(devOrigin);
    }
  });

  it.each(['https://other.example', 'null', '::nonsense::', 'http://studio.example'])(
    'withholds CORS from %j while still varying on Origin',
    (origin) => {
      const h = guard.createSecurityHeaders(bare({ Origin: origin }));

      expect(h.Vary).toBe('Origin');
      expect(h['Access-Control-Allow-Origin']).toBeUndefined();
    },
  );
});

describe('withSecurity', () => {
  describe('origin and method checks', () => {
    it('lets the app and the configured URL in, keeps others out, for preflights and real requests', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/),
          fc.constantFrom('own', 'public', 'stranger'),
          fc.boolean(),
          async (sub, caller, isPreflight) => {
            const own = `https://${sub}.own.example`;
            const pub = `https://${sub}.pub.example`;
            const origin = { own, public: pub, stranger: 'https://stranger.example' }[caller];
            vi.stubEnv('VITE_PUBLIC_APP_URL', pub);

            const inner = vi.fn(async () => new Response('fine', { headers: { Vary: 'Accept-Language' } }));

            const preflightHeader: Record<string, string> = isPreflight
              ? { 'Access-Control-Request-Method': 'POST' }
              : {};

            const req = new Request(`${own}/api/do`, {
              method: isPreflight ? 'OPTIONS' : 'POST',
              headers: { Origin: origin, ...preflightHeader },
            });

            const res = await guard.withSecurity(inner, { rateLimit: false, allowedMethods: ['POST'] })({
              request: req,
              context: {},
              params: {},
            } as never);

            const welcome = caller !== 'stranger';
            const varyList = (res.headers.get('Vary') ?? '').split(',').map((s) => s.trim().toLowerCase());

            expect(res.status).toBe(!welcome ? 403 : isPreflight ? 204 : 200);
            expect(res.headers.get('Access-Control-Allow-Origin')).toBe(welcome ? origin : null);
            expect(varyList).toContain('origin');
            expect(inner).toHaveBeenCalledTimes(welcome && !isPreflight ? 1 : 0);

            vi.unstubAllEnvs();
          },
        ),
      );
    });

    it('rejects a preflight for a method outside the CORS list', async () => {
      const res = await through(() => new Response('-'), {
        method: 'OPTIONS',
        headers: { Origin: HOST, 'Access-Control-Request-Method': 'CONNECT' },
      });

      expect(res.status).toBe(403);
    });

    it('accepts an Origin-less preflight with 204', async () => {
      expect((await through(() => new Response('-'), { method: 'OPTIONS' })).status).toBe(204);
    });

    it('answers 405 for a method the route does not take, without running it', async () => {
      const inner = vi.fn(() => new Response('-'));
      const res = await through(inner, { method: 'PUT', options: { allowedMethods: ['GET'] } });

      expect(res.status).toBe(405);
      expect(await res.text()).toBe('Method not allowed');
      expect(inner).not.toHaveBeenCalled();
    });

    it('lets a self-verifying route skip the Origin check, without granting CORS', async () => {
      const inner = vi.fn(() => new Response('accepted'));
      const options: Opts = { signedRequestsOnly: true, allowedMethods: ['POST'] };
      const foreign = { Origin: 'https://payments.example' };

      const res = await through(inner, { headers: foreign, options });
      expect(res.status).toBe(200);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();

      expect((await through(inner, { method: 'GET', headers: foreign, options })).status).toBe(405);
    });

    it('answers 403 text with security headers for a foreign origin', async () => {
      const res = await through(() => new Response('-'), { headers: { Origin: 'https://phish.example' } });

      expect(res.status).toBe(403);
      expect(await res.text()).toBe('Origin not allowed');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    });
  });

  describe('rate limiting', () => {
    it('answers 503 when the client address cannot be trusted', async () => {
      expect((await through(() => new Response('-'), { context: {} })).status).toBe(503);
    });

    it('does not count requests when rateLimit is off', async () => {
      expect((await through(() => new Response('-'), { context: {}, options: { rateLimit: false } })).status).toBe(200);
    });

    it('answers 429 with Retry-After and reset headers once the budget is used up', async () => {
      const ctx = { clientAddress: nextClient() };
      const fire = () => through(() => new Response('-'), { path: '/api/github-search', context: ctx });

      for (let n = 0; n < 30; n += 1) {
        expect((await fire()).status).toBe(200);
      }

      const res = await fire();
      const wait = Number(res.headers.get('Retry-After'));

      expect(res.status).toBe(429);
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(60);
      expect(Number(res.headers.get('X-RateLimit-Reset'))).toBeGreaterThan(Date.now());
    });
  });

  describe('successful answers', () => {
    it('keep their status and body and gain the security headers', async () => {
      const res = await through(() => Response.json({ created: 'yes' }, { status: 201 }));

      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ created: 'yes' });
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    });

    it('get Origin appended to an existing Vary', async () => {
      const res = await through(() => new Response('-', { headers: { Vary: 'Cookie' } }), {
        headers: { Origin: HOST },
      });

      expect(res.headers.get('Vary')).toBe('Cookie, Origin');
    });

    it('keep a Vary that already covers Origin or is a wildcard', async () => {
      for (const existing of ['ORIGIN', '*', 'Accept, Origin']) {
        const res = await through(() => new Response('-', { headers: { Vary: existing } }), {
          headers: { Origin: HOST },
        });
        expect(res.headers.get('Vary')).toBe(existing);
      }
    });
  });

  describe('failures', () => {
    it('pass a thrown Response through with its status, text and hardening headers', async () => {
      const res = await through(() => {
        throw new Response('Model not found', { status: 404 });
      });

      expect(res.status).toBe(404);
      expect(await res.text()).toBe('Model not found');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    });

    it('keep a thrown JSON Response body as it is', async () => {
      const res = await through(() => {
        throw Response.json({ conflict: 'version' }, { status: 409 });
      });

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ conflict: 'version' });
    });

    it.each([
      ['ApiError', 400],
      ['PayloadTooLargeError', 413],
      ['TimeoutError', 408],
      ['RequestAbortedError', 499],
      ['CustomQuotaError', 402],
    ])('serialise a typed %s error with status %i', async (kind, code) => {
      const payload = { error: true, message: `${kind}!`, statusCode: code, isRetryable: true };

      const res = await through(() => {
        throw Object.assign(new Error(payload.message), { name: kind, status: code, body: payload });
      });

      expect(res.status).toBe(code);
      expect(await res.json()).toEqual(payload);
    });

    it('hide an unknown error behind a generic 500 outside development', async () => {
      silenceErrors();

      const res = await through(() => {
        throw new Error('fetch https://provider.example?token=secret-123 exploded');
      });

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: true, message: 'An unexpected error occurred' });
    });

    it('treat an error whose body is not an object as unknown', async () => {
      silenceErrors();

      const res = await through(() => {
        throw Object.assign(new Error('weird'), { status: 418, body: 'teapot' });
      });

      expect(res.status).toBe(500);
    });

    it('treat a thrown non-Error value as unknown', async () => {
      silenceErrors();

      const res = await through(() => {
        throw 'just a string';
      });

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: true, message: 'An unexpected error occurred' });
    });

    it('reveal the real message in development', async () => {
      setNodeEnv('development');
      silenceErrors();

      const res = await through(() => {
        throw new Error('cache unreachable');
      });

      expect(await res.json()).toEqual({ error: true, message: 'cache unreachable' });
    });
  });
});

import crypto from 'node:crypto';

/*
 * App connectors: /<slug>/_connect/<service>/<path> (and /_dev/<slug>/…).
 * The app calls an outside service through its own host; the host reads the
 * project's secret for that environment, adds it, and forwards only the calls
 * allowed below. The key never reaches the browser. Mirrors
 * app/lib/team/connectors.ts in Devr.
 */

const MAX_BODY = 1024 * 1024;
const WINDOW_MS = 60_000;
const PER_APP = 120;
const PER_VISITOR = 30;
const UPSTREAM_TIMEOUT_MS = 120_000;

/** Each rule: method + path pattern (no leading slash). */
export const SERVICES = {
  stripe: {
    secret: 'STRIPE_SECRET_KEY',
    signedIn: false,
    base: 'https://api.stripe.com/',
    auth: (key) => ({ Authorization: `Bearer ${key}` }),
    allow: [
      ['POST', /^v1\/checkout\/sessions$/],
      ['GET', /^v1\/checkout\/sessions\/cs_[A-Za-z0-9_]+$/],
      ['GET', /^v1\/products$/],
      ['GET', /^v1\/prices$/],
    ],
  },
  resend: {
    secret: 'RESEND_API_KEY',
    signedIn: true,
    base: 'https://api.resend.com/',
    auth: (key) => ({ Authorization: `Bearer ${key}` }),
    allow: [['POST', /^emails$/]],
  },
  openai: {
    secret: 'OPENAI_API_KEY',
    signedIn: true,
    base: 'https://api.openai.com/',
    auth: (key) => ({ Authorization: `Bearer ${key}` }),
    allow: [['POST', /^v1\/(responses|chat\/completions|embeddings|images\/generations)$/]],
  },
  anthropic: {
    secret: 'ANTHROPIC_API_KEY',
    signedIn: true,
    base: 'https://api.anthropic.com/',
    auth: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    allow: [['POST', /^v1\/messages$/]],
  },
  slack: {
    secret: 'SLACK_WEBHOOK_URL',
    signedIn: true,

    // The secret is the whole webhook URL.
    base: null,
    auth: () => ({}),
    allow: [['POST', /^$/]],
  },
};

/** Which upstream call a request maps to, or why it is refused. */
export function planCall(service, method, path) {
  const spec = Object.hasOwn(SERVICES, service) ? SERVICES[service] : null;

  if (!spec) {
    return { error: 'unknown_service', status: 404 };
  }

  const clean = path.replace(/^\/+/, '');

  if (clean.includes('..') || clean.includes('//') || /[\s\\]/.test(clean)) {
    return { error: 'not_allowed', status: 403 };
  }

  const allowed = spec.allow.some(([verb, pattern]) => verb === method && pattern.test(clean));

  return allowed ? { spec, path: clean } : { error: 'not_allowed', status: 403 };
}

export function upstreamUrl(spec, path, secret, search = '') {
  if (!spec.base) {
    const url = new URL(secret);

    if (url.protocol !== 'https:' || url.hostname !== 'hooks.slack.com') {
      throw new Error('SLACK_WEBHOOK_URL must be an https://hooks.slack.com/ URL.');
    }

    return url.href;
  }

  return new URL(path + search, spec.base).href;
}

/* ---------- secrets (same scheme as Devr's app/lib/.server/team/secrets.ts) ---------- */

const keyCache = new Map();

// The one sealed format ("v1") and its salt. Must match the Studio's secrets.ts.
const SALTS = { v1: 'devr/team-secrets' };

function deriveKey(secret, version) {
  const cacheKey = `${version}:${secret}`;
  let key = keyCache.get(cacheKey);

  if (!key) {
    key = (async () => {
      const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, [
        'deriveKey',
      ]);

      return crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: new TextEncoder().encode(SALTS[version]),
          info: new TextEncoder().encode('aes-256-gcm v1'),
        },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt'],
      );
    })();
    keyCache.set(cacheKey, key);
  }

  return key;
}

export async function decryptSecret(masterKey, sealed, context) {
  const [version, iv, ciphertext] = String(sealed).split('.');

  if (!SALTS[version] || !iv || !ciphertext) {
    throw new Error('Unrecognized secret format');
  }

  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(iv, 'base64url'), additionalData: new TextEncoder().encode(context) },
    await deriveKey(masterKey, version),
    Buffer.from(ciphertext, 'base64url'),
  );

  return new TextDecoder().decode(plaintext);
}

/* ---------- rate limits ---------- */

const hits = new Map();

export function allow(bucket, limit, now = Date.now()) {
  const entry = hits.get(bucket);

  if (!entry || entry.reset <= now) {
    hits.set(bucket, { count: 1, reset: now + WINDOW_MS });

    if (hits.size > 10_000) {
      for (const [key, value] of hits) {
        if (value.reset <= now) {
          hits.delete(key);
        }
      }
    }

    return true;
  }

  entry.count++;

  return entry.count <= limit;
}

/* ---------- handler ---------- */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Studio',
  'Access-Control-Max-Age': '600',
};

function fail(res, status, code, message) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...CORS,
  });
  res.end(JSON.stringify({ error: message, code }));
}

const MESSAGES = {
  unknown_service: 'This app uses a connector Devr does not know.',
  not_allowed: 'This call is not allowed through the connector.',
};

async function readRaw(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_BODY) {
      return null;
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

/**
 * @param sql postgres client
 * @param deps.masterKey TEAM_SECRET_KEY (connectors are off without it)
 * @param deps.currentUser (req, ctx) => Promise<{ user }> from the built-in backend
 */
export function createConnectors(sql, { masterKey, previousKey = '', currentUser, clientIp }) {
  return async function handleConnect(req, res, ctx, rest, search) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }

    const [service = '', ...pathParts] = rest.split('/');
    const plan = planCall(service, req.method, pathParts.join('/'));

    if (plan.error) {
      return fail(res, plan.status, plan.error, MESSAGES[plan.error]);
    }

    if (!masterKey) {
      return fail(res, 503, 'not_configured', 'Connectors are not switched on for this app host yet.');
    }

    if (!allow(`app:${ctx.appId}:${ctx.env}`, PER_APP) || !allow(`ip:${ctx.appId}:${clientIp(req)}`, PER_VISITOR)) {
      res.setHeader('Retry-After', '60');
      return fail(res, 429, 'rate_limited', 'Too many requests. Try again in a minute.');
    }

    if (plan.spec.signedIn) {
      const { user } = await currentUser(req, ctx);

      if (!user) {
        return fail(res, 401, 'sign_in_required', 'Sign in to use this.');
      }
    }

    const [row] = await sql`
      select s.project_id, s.sealed from team_project_secrets s
      join studio_apps a on a.project_id = s.project_id
      where a.id = ${ctx.appId} and s.env = ${ctx.env} and s.name = ${plan.spec.secret}`.catch((error) => {
      if (error?.code === '42P01') {
        return [];
      }

      throw error;
    });

    if (!row) {
      return fail(
        res,
        424,
        'missing_secret',
        `Add ${plan.spec.secret} for ${ctx.env === 'dev' ? 'Dev' : 'Prod'} in Devr under Settings → Secrets.`,
      );
    }

    let secret;

    try {
      const context = `project-secret:${row.project_id}:${ctx.env}:${plan.spec.secret}`;

      // While TEAM_SECRET_KEY is being rotated, rows not yet re-encrypted still open with the previous key.
      secret = await decryptSecret(masterKey, row.sealed, context).catch((error) => {
        if (!previousKey) {
          throw error;
        }

        return decryptSecret(previousKey, row.sealed, context);
      });
    } catch {
      return fail(res, 500, 'secret_unreadable', `${plan.spec.secret} could not be read. Save it again in Devr.`);
    }

    const body = req.method === 'GET' ? undefined : await readRaw(req);

    if (body === null) {
      return fail(res, 413, 'too_large', 'Request body is too large (max 1 MB).');
    }

    let target;

    try {
      target = upstreamUrl(plan.spec, plan.path, secret, search);
    } catch (error) {
      return fail(res, 424, 'bad_secret', error.message);
    }

    const headers = { ...plan.spec.auth(secret) };
    const type = req.headers['content-type'];

    if (type) {
      headers['Content-Type'] = String(type);
    }

    if (req.headers.accept) {
      headers.Accept = String(req.headers.accept);
    }

    let upstream;

    try {
      upstream = await fetch(target, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      return fail(res, 502, 'upstream_unreachable', `${service} could not be reached. Try again.`);
    }

    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...CORS,
    });

    if (!upstream.body) {
      return res.end();
    }

    // Streams through, so streamed model replies arrive as they are written.
    for await (const chunk of upstream.body) {
      res.write(chunk);
    }

    return res.end();
  };
}

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { createFiles, linkKey } from './files.mjs';
import { acceptInvite, invitePage, readForm, sameOrigin, sha256 as inviteHash, sqlInviteStore, validToken } from './invites.mjs';
import {
  access,
  canCreate,
  HttpError,
  isAdmin,
  devrRole,
  parseListQuery,
  publicRecord,
  publicUser,
  validateRecord,
  ValidationError,
} from './rules.mjs';

/*
 * Built-in backend for published apps, served at <mount>_api/...
 * Users, sessions and records are separate per app and per environment.
 * Rules come from studio.backend.json: dev uses the live config, prod uses the
 * config captured in the release that is on prod.
 */

const pbkdf2 = promisify(crypto.pbkdf2);
const ITERATIONS = 100_000; // same format as Studio's own passwords
const SESSION_DAYS = 30;
const MAX_BODY = 256 * 1024;
const MAX_RECORDS_PER_APP = 200_000;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await pbkdf2(password, salt, ITERATIONS, 32, 'sha256');

  return `pbkdf2$${ITERATIONS}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iterationText, saltText, hashText] = String(stored).split('$');
  const iterations = Number(iterationText);

  if (scheme !== 'pbkdf2' || !Number.isInteger(iterations) || !saltText || !hashText) {
    return false;
  }

  const expected = Buffer.from(hashText, 'base64');
  const actual = await pbkdf2(password, Buffer.from(saltText, 'base64'), iterations, expected.length, 'sha256');

  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/* ---------- throttling (single instance, in memory) ---------- */

const attempts = new Map(); // key -> { count, resetAt }

function hit(key, limit, windowMs) {
  const now = Date.now();
  const entry = attempts.get(key);

  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }

  entry.count += 1;

  return entry.count > limit;
}

function isLimited(key, limit) {
  const entry = attempts.get(key);
  return Boolean(entry && entry.resetAt > Date.now() && entry.count >= limit);
}

setInterval(() => {
  const now = Date.now();

  for (const [key, entry] of attempts) {
    if (entry.resetAt < now) {
      attempts.delete(key);
    }
  }
}, 60_000).unref();

/* ---------- helpers ---------- */


const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Studio',
  'Access-Control-Max-Age': '600',
};

function json(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...CORS,
    ...headers,
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > MAX_BODY) {
      throw new HttpError(413, 'Request body is too large (max 256 KB).');
    }

    chunks.push(chunk);
  }

  if (size === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    throw new HttpError(400, 'Send a JSON body.');
  }
}

export function clientIp(req) {
  return (
    String(req.headers['x-real-ip'] || '').trim() ||
    String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim() ||
    req.socket.remoteAddress ||
    'unknown'
  );
}

/**
 * The session cookie's name. With its own origin (own-address mode) the name
 * carries the __Host- prefix: browsers then only accept it Secure, with
 * Path=/ and no Domain, so it can never be set for, or sent to, another app's
 * address. Plain http on this machine can't be Secure, so it goes without.
 */
function cookieName(req, ctx) {
  const name = ctx.env === 'dev' ? 'studio_dev_session' : 'studio_session';
  return ctx.ownOrigin && !isLocalHttp(req) ? `__Host-${name}` : name;
}

function readCookie(req, name) {
  const header = String(req.headers.cookie || '');

  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');

    if (key === name) {
      return decodeURIComponent(rest.join('='));
    }
  }

  return null;
}

/** Plain http only on this machine (local development); everywhere else the cookie is Secure. */
function isLocalHttp(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();

  return (
    proto !== 'https' &&
    !req.socket?.encrypted &&
    (['localhost', '127.0.0.1', '[::1]'].includes(host) || host.endsWith('.localhost'))
  );
}

/**
 * Apps on their own origins under one domain are still the same *site*, so
 * the browser sends an app's SameSite=Lax cookie along with requests another
 * app's script makes to it. Those requests never carry the session: only the
 * app's own pages (same-origin), a typed address or bookmark ("none"), and
 * following a link (a navigation) do.
 */
function fromAnotherApp(req) {
  const site = String(req.headers['sec-fetch-site'] || '');
  const mode = String(req.headers['sec-fetch-mode'] || '');

  return (site === 'same-site' || site === 'cross-site') && mode !== 'navigate';
}

/**
 * The session cookie, HttpOnly (no page script reads it) and SameSite=Lax.
 *   Own origin:    __Host-studio_session=...; Path=/  (host-only: no Domain)
 *   Shared origin: studio_session=...; Path=/<slug>/ (or /_dev/<slug>/). A
 *                  path keeps the browser from sending app A's session to app
 *                  B's backend, but it is not a security boundary between apps.
 */
export function sessionCookie(req, ctx, token, maxAgeSeconds) {
  const secure = isLocalHttp(req) ? '' : '; Secure';
  const path = ctx.ownOrigin ? '/' : ctx.mount;

  return `${cookieName(req, ctx)}=${token ? encodeURIComponent(token) : ''}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';

  if (!EMAIL.test(email) || email.length > 254) {
    throw new HttpError(400, 'Enter a valid email address.');
  }

  return email;
}

function checkPassword(value) {
  if (typeof value !== 'string' || value.length < 8) {
    throw new HttpError(400, 'Use a password of at least 8 characters.');
  }

  if (value.length > 256) {
    throw new HttpError(400, 'That password is too long.');
  }

  return value;
}

/* ---------- backend ---------- */

/**
 * @param deps.masterKey TEAM_SECRET_KEY: signs private file links (random per process without it)
 * @param deps.fileQuotaBytes file storage per app
 */
export function createBackend(sql, { masterKey, fileQuotaBytes } = {}) {
  const handleFiles = createFiles(sql, { key: linkKey(masterKey), quotaBytes: fileQuotaBytes });
  const configCache = new Map();

  async function loadConfig(app) {
    const key = `${app.appId}:${app.env}:${app.releaseId ?? ''}`;
    const hit = configCache.get(key);

    if (hit && hit.expires > Date.now()) {
      return hit.value;
    }

    const rows =
      app.env === 'dev'
        ? await sql`select config from studio_app_backends where app_id = ${app.appId}`
        : await sql`select backend as config from studio_app_releases where id = ${app.releaseId}`;

    const value = rows[0]?.config ?? null;
    configCache.set(key, { value, expires: Date.now() + 3000 });

    return value;
  }

  async function currentUser(req, ctx) {
    const header = String(req.headers.authorization || '');
    const cookie = ctx.ownOrigin && fromAnotherApp(req) ? null : readCookie(req, cookieName(req, ctx));
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : cookie;

    if (!token || token.length > 200) {
      return { user: null, viaCookie: false, token: null };
    }

    const [row] = await sql`
      select u.id, u.email, u.name, u.role, u.disabled, u.created_at
      from app_sessions s join app_users u on u.id = s.user_id
      where s.token_hash = ${sha256(token)} and s.expires_at > now()
        and u.app_id = ${ctx.appId} and u.env = ${ctx.env}`;

    if (!row || row.disabled) {
      return { user: null, viaCookie: false, token: null };
    }

    return { user: row, viaCookie: !header.startsWith('Bearer '), token };
  }

  async function newSession(user) {
    const token = crypto.randomBytes(32).toString('base64url');

    await sql`
      insert into app_sessions (token_hash, user_id, expires_at)
      values (${sha256(token)}, ${user.id}, now() + ${`${SESSION_DAYS} days`}::interval)`;
    await sql`update app_users set last_login_at = now() where id = ${user.id}`;

    return token;
  }

  async function startSession(req, res, ctx, user, status = 200) {
    const token = await newSession(user);

    json(res, status, { user: publicUser(user), token }, {
      'Set-Cookie': sessionCookie(req, ctx, token, SESSION_DAYS * 86400),
    });
  }

  async function handleAuth(req, res, ctx, config, action, auth) {
    const ip = clientIp(req);

    if (action === 'me' && req.method === 'GET') {
      if (!auth.user) {
        throw new HttpError(401, 'Not signed in.', 'unauthenticated');
      }

      return json(res, 200, { user: publicUser(auth.user) });
    }

    if (req.method !== 'POST') {
      throw new HttpError(405, 'Method not allowed.');
    }

    if (action === 'signout') {
      if (auth.token) {
        await sql`delete from app_sessions where token_hash = ${sha256(auth.token)}`;
      }

      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, ctx, null, 0) });
    }

    const body = await readBody(req);
    const devr = config.devr && config.devr.enabled !== false ? config.devr : null;

    // Sign in with Devr: redeem the grant Studio recorded (code: redirect, verifier: Studio preview).
    if (action === 'devr') {
      if (!devr) {
        throw new HttpError(404, 'This app does not use Sign in with Devr.', 'devr_off');
      }

      if (hit(`devr:${ip}`, 600, 10 * 60_000)) {
        throw new HttpError(429, 'Too many attempts. Try again in a few minutes.', 'throttled');
      }

      const code = typeof body.code === 'string' && body.code.length <= 100 ? body.code : null;
      const verifier = typeof body.verifier === 'string' && /^[0-9a-f]{64}$/.test(body.verifier) ? body.verifier : null;

      if (!code && !(verifier && ctx.env === 'dev')) {
        throw new HttpError(400, 'Missing sign-in code.', 'invalid_code');
      }

      const grant = code ? sql`s.code_hash = ${sha256(code)}` : sql`s.challenge = ${sha256(verifier)}`;
      const [member] = await sql`
        update team_app_signins s set used_at = now()
        from team_users u
        where u.id = s.user_id and ${grant} and s.app_id = ${ctx.appId} and s.env = ${ctx.env}
          and s.used_at is null and s.expires_at > now()
        returning u.email, u.name, u.role as team_role, u.disabled`;

      if (!member) {
        throw code
          ? new HttpError(400, 'This sign-in link has expired. Try again.', 'invalid_code')
          : new HttpError(409, 'Waiting for you to continue in the Devr window.', 'pending');
      }

      if (member.disabled) {
        throw new HttpError(403, 'Your Devr account is disabled.', 'disabled');
      }

      const email = String(member.email).toLowerCase();
      const [existing] = await sql`
        select id, email, name, role, disabled, password_hash, created_at from app_users
        where app_id = ${ctx.appId} and env = ${ctx.env} and email = ${email}`;

      if (existing?.disabled) {
        throw new HttpError(403, 'Your account in this app is disabled. Ask an app admin.', 'disabled');
      }

      if (existing) {
        /*
         * Someone may have signed up with this email and a password before the
         * real person arrived. Devr proves who owns the email, so the
         * password stops working and other sessions end.
         */
        if (existing.password_hash !== 'devr') {
          await sql`update app_users set password_hash = 'devr' where id = ${existing.id}`;
          await sql`delete from app_sessions where user_id = ${existing.id}`;
        }

        return startSession(req, res, ctx, existing);
      }

      const [{ count }] = await sql`
        select count(*)::int as count from app_users where app_id = ${ctx.appId} and env = ${ctx.env}`;
      const [user] = await sql`
        insert into app_users (app_id, env, email, name, password_hash, role)
        values (${ctx.appId}, ${ctx.env}, ${email}, ${String(member.name || '').slice(0, 80)}, 'devr',
          ${devrRole(config, member.team_role, count === 0)})
        on conflict (app_id, env, email) do update set name = app_users.name
        returning id, email, name, role, created_at`;

      return startSession(req, res, ctx, user, 201);
    }

    if (devr?.only && (action === 'signup' || action === 'signin')) {
      throw new HttpError(403, 'This app uses Sign in with Devr only.', 'devr_only');
    }

    if (action === 'signup') {
      if (config.signup?.enabled === false) {
        throw new HttpError(403, 'Sign-up is closed for this app. Ask an admin for an account.', 'signup_closed');
      }

      if (hit(`signup:${ctx.appId}:${ip}`, 20, 3600_000)) {
        throw new HttpError(429, 'Too many sign-ups from this network. Try again later.', 'throttled');
      }

      const email = normalizeEmail(body.email);
      const password = checkPassword(body.password);
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';

      const [{ count }] = await sql`
        select count(*)::int as count from app_users where app_id = ${ctx.appId} and env = ${ctx.env}`;
      const role =
        count === 0 && config.signup?.firstUserRole
          ? config.signup.firstUserRole
          : (config.signup?.role ?? config.roles[config.roles.length - 1]);

      const [user] = await sql`
        insert into app_users (app_id, env, email, name, password_hash, role)
        values (${ctx.appId}, ${ctx.env}, ${email}, ${name}, ${await hashPassword(password)}, ${role})
        on conflict (app_id, env, email) do nothing
        returning id, email, name, role, created_at`;

      if (!user) {
        throw new HttpError(409, 'An account with this email already exists. Sign in instead.', 'email_taken');
      }

      return startSession(req, res, ctx, user, 201);
    }

    if (action === 'signin') {
      const email = normalizeEmail(body.email);
      const password = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
      const pairKey = `signin:${ctx.appId}:${ctx.env}:${email}`;
      const ipKey = `signin-ip:${ip}`;

      if (isLimited(pairKey, 10) || isLimited(ipKey, 100)) {
        throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.', 'throttled');
      }

      const [user] = await sql`
        select id, email, name, role, disabled, password_hash, created_at from app_users
        where app_id = ${ctx.appId} and env = ${ctx.env} and email = ${email}`;

      const ok = user && !user.disabled && (await verifyPassword(password, user.password_hash));

      if (!ok) {
        hit(pairKey, 10, 15 * 60_000);
        hit(ipKey, 100, 15 * 60_000);
        throw new HttpError(401, 'Email or password is wrong.', 'invalid_credentials');
      }

      attempts.delete(pairKey);

      return startSession(req, res, ctx, user);
    }

    if (action === 'password') {
      if (!auth.user) {
        throw new HttpError(401, 'Not signed in.', 'unauthenticated');
      }

      const [row] = await sql`select password_hash from app_users where id = ${auth.user.id}`;

      if (!(await verifyPassword(String(body.currentPassword ?? '').slice(0, 256), row.password_hash))) {
        throw new HttpError(400, 'Your current password is wrong.', 'invalid_credentials');
      }

      const next = checkPassword(body.newPassword);
      await sql`update app_users set password_hash = ${await hashPassword(next)} where id = ${auth.user.id}`;
      await sql`delete from app_sessions where user_id = ${auth.user.id} and token_hash <> ${sha256(auth.token)}`;

      return json(res, 200, { ok: true });
    }

    throw new HttpError(404, 'Unknown auth endpoint.');
  }

  function html(res, status, body, headers = {}) {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      ...headers,
    });
    res.end(body);
  }

  /* Invite links from Devr: GET shows the Join page, POST redeems the invite and signs in. */
  async function handleInvite(req, res, ctx, config, searchParams) {
    const store = sqlInviteStore(sql, ctx);
    const ip = clientIp(req);

    if (req.method === 'GET' || req.method === 'HEAD') {
      const token = validToken(searchParams.get('token'));
      const invite = token ? await store.peekInvite(inviteHash(token)) : null;

      if (!invite) {
        return html(res, 410, invitePage({ kind: 'invalid' }));
      }

      return html(res, 200, invitePage({ kind: 'join', ...invite, token }));
    }

    if (req.method !== 'POST') {
      throw new HttpError(405, 'Method not allowed.');
    }

    if (hit(`invite:${ip}`, 30, 10 * 60_000)) {
      return html(res, 429, invitePage({ kind: 'invalid', error: 'Too many attempts. Wait a few minutes and try again.' }));
    }

    if (!sameOrigin(req)) {
      return html(res, 403, invitePage({ kind: 'invalid', error: 'Open the invite link from your email to join.' }));
    }

    const form = await readForm(req);

    if (!form) {
      return html(res, 413, invitePage({ kind: 'invalid', error: 'That request was too large.' }));
    }

    const token = form.get('token') ?? '';
    const result = await acceptInvite(store, {
      token,
      password: form.get('password') ?? '',
      roles: config.roles,
      hashPassword,
    });

    if (result.error) {
      if (result.code === 'password') {
        const invite = await store.peekInvite(inviteHash(token));

        if (invite) {
          return html(res, 400, invitePage({ kind: 'join', ...invite, token, error: result.error }));
        }
      }

      return html(res, result.code === 'expired' ? 410 : 400, invitePage({ kind: 'invalid', error: result.error }));
    }

    const session = await newSession(result.user);

    res.writeHead(303, {
      Location: ctx.mount,
      'Set-Cookie': sessionCookie(req, ctx, session, SESSION_DAYS * 86400),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });

    return res.end();
  }

  async function handleUsers(req, res, ctx, config, id, auth) {
    if (!auth.user) {
      throw new HttpError(401, 'Not signed in.', 'unauthenticated');
    }

    if (!isAdmin(config, auth.user)) {
      throw new HttpError(403, 'Only app admins can manage users.', 'forbidden');
    }

    if (!id && req.method === 'GET') {
      const rows = await sql`
        select id, email, name, role, disabled, created_at, last_login_at from app_users
        where app_id = ${ctx.appId} and env = ${ctx.env} order by created_at`;

      return json(res, 200, {
        items: rows.map((row) => ({ ...publicUser(row), disabled: row.disabled, lastLoginAt: row.last_login_at })),
      });
    }

    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      throw new HttpError(404, 'Unknown user.');
    }

    if (req.method === 'PATCH') {
      const body = await readBody(req);

      if (body.role !== undefined && !config.roles.includes(body.role)) {
        throw new HttpError(400, `Unknown role. Roles: ${config.roles.join(', ')}.`);
      }

      if (id === auth.user.id && (body.disabled === true || (body.role && !isAdmin(config, { role: body.role })))) {
        throw new HttpError(400, 'You cannot remove your own admin access.');
      }

      const [user] = await sql`
        update app_users set
          role = coalesce(${body.role ?? null}, role),
          disabled = coalesce(${typeof body.disabled === 'boolean' ? body.disabled : null}, disabled),
          name = coalesce(${typeof body.name === 'string' ? body.name.trim().slice(0, 80) : null}, name)
        where id = ${id} and app_id = ${ctx.appId} and env = ${ctx.env}
        returning id, email, name, role, disabled, created_at`;

      if (!user) {
        throw new HttpError(404, 'Unknown user.');
      }

      if (user.disabled) {
        await sql`delete from app_sessions where user_id = ${user.id}`;
      }

      return json(res, 200, publicUser(user));
    }

    if (req.method === 'DELETE') {
      if (id === auth.user.id) {
        throw new HttpError(400, 'You cannot delete your own account here.');
      }

      await sql`delete from app_users where id = ${id} and app_id = ${ctx.appId} and env = ${ctx.env}`;

      return json(res, 204);
    }

    throw new HttpError(405, 'Method not allowed.');
  }

  async function handleData(req, res, ctx, config, collection, id, auth, searchParams) {
    const spec = config.collections?.[collection];

    if (!spec) {
      throw new HttpError(404, `Unknown collection "${collection}".`, 'unknown_collection');
    }

    const deny = () => {
      throw auth.user
        ? new HttpError(403, 'You do not have permission to do that.', 'forbidden')
        : new HttpError(401, 'Sign in to continue.', 'unauthenticated');
    };

    if (!id && req.method === 'GET') {
      const level = access(spec.rules.read, auth.user);

      if (level === 'none') {
        deny();
      }

      const { limit, offset, where, sort } = parseListQuery(searchParams, spec);
      const ownerFilter = level === 'own' ? sql`and owner_id = ${auth.user.id}` : sql``;
      const whereFilter = where ? sql`and data @> ${sql.json(where)}` : sql``;
      const direction = sort.desc ? sql`desc` : sql`asc`;
      const orderBy =
        sort.field === 'createdAt'
          ? sql`created_at ${direction}`
          : sort.field === 'updatedAt'
            ? sql`updated_at ${direction}`
            : sort.numeric
              ? sql`(data->>${sort.field})::numeric ${direction} nulls last, created_at desc`
              : sql`data->>${sort.field} ${direction} nulls last, created_at desc`;

      const rows = await sql`
        select id, owner_id, data, created_at, updated_at, count(*) over() as total
        from app_records
        where app_id = ${ctx.appId} and env = ${ctx.env} and collection = ${collection}
          ${ownerFilter} ${whereFilter}
        order by ${orderBy}
        limit ${limit} offset ${offset}`;

      return json(res, 200, { items: rows.map(publicRecord), total: Number(rows[0]?.total ?? 0) });
    }

    if (!id && req.method === 'POST') {
      if (!canCreate(spec.rules.create, auth.user)) {
        deny();
      }

      const values = validateRecord(spec, await readBody(req));
      const [{ count }] = await sql`select count(*)::int as count from app_records where app_id = ${ctx.appId}`;

      if (count >= MAX_RECORDS_PER_APP) {
        throw new HttpError(507, 'This app has reached its storage limit.');
      }

      const [row] = await sql`
        insert into app_records (app_id, env, collection, owner_id, data)
        values (${ctx.appId}, ${ctx.env}, ${collection}, ${auth.user?.id ?? null}, ${sql.json(values)})
        returning id, owner_id, data, created_at, updated_at`;

      return json(res, 201, publicRecord(row));
    }

    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      throw new HttpError(404, 'Record not found.', 'not_found');
    }

    const [record] = await sql`
      select id, owner_id, data, created_at, updated_at from app_records
      where id = ${id} and app_id = ${ctx.appId} and env = ${ctx.env} and collection = ${collection}`;

    const allowed = (rule) => {
      const level = access(rule, auth.user);
      return level === 'all' || (level === 'own' && record?.owner_id === auth.user?.id);
    };

    const op = { GET: 'read', PATCH: 'update', PUT: 'update', DELETE: 'delete' }[req.method];

    if (!op) {
      throw new HttpError(405, 'Method not allowed.');
    }

    // Same answer for "missing" and "not yours", so ids cannot be probed.
    if (!record || !allowed(spec.rules[op])) {
      if (!record || access(spec.rules[op], auth.user) !== 'none') {
        throw new HttpError(404, 'Record not found.', 'not_found');
      }

      deny();
    }

    if (op === 'read') {
      return json(res, 200, publicRecord(record));
    }

    if (op === 'delete') {
      await sql`delete from app_records where id = ${record.id}`;
      return json(res, 204);
    }

    const values = validateRecord(spec, await readBody(req), { partial: true });
    const merged = { ...record.data, ...values };
    validateRecord(spec, merged);

    const [row] = await sql`
      update app_records set data = ${sql.json(merged)}, updated_at = now()
      where id = ${record.id}
      returning id, owner_id, data, created_at, updated_at`;

    return json(res, 200, publicRecord(row));
  }

  /**
   * ctx: { appId, env, mount, ownOrigin, releaseId } for the app the address names.
   * path: the part after "_api/".
   */
  async function handleApi(req, res, ctx, path, searchParams) {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS);
        return res.end();
      }

      const config = await loadConfig(ctx);

      if (!config) {
        throw new HttpError(404, 'This app has no backend. Add studio.backend.json in Devr.', 'no_backend');
      }

      // The host already decoded the path once; a second decode must not throw on a literal "%".
      const parts = path
        .split('/')
        .filter(Boolean)
        .map((part) => {
          try {
            return decodeURIComponent(part);
          } catch {
            return part;
          }
        });
      // Invite links are opened from email, before the person has a session (no X-Studio header).
      if (parts[0] === 'auth' && parts[1] === 'invite' && parts.length === 2) {
        return await handleInvite(req, res, ctx, config, searchParams);
      }

      const auth = await currentUser(req, ctx);

      // Cookie-authenticated writes must come from the SDK (custom header ⇒ no cross-site forms).
      if (auth.viaCookie && req.method !== 'GET' && req.headers['x-studio'] !== '1') {
        throw new HttpError(403, 'Missing X-Studio header.', 'csrf');
      }

      if (parts[0] === 'config' && parts.length === 1) {
        return json(res, 200, {
          roles: config.roles,
          signup: { enabled: config.signup?.enabled !== false && !config.devr?.only },
          devr: Boolean(config.devr && config.devr.enabled !== false),
          collections: Object.keys(config.collections ?? {}),
          files: Boolean(config.files),
        });
      }

      if (parts[0] === 'auth' && parts.length === 2) {
        return await handleAuth(req, res, ctx, config, parts[1], auth);
      }

      if (parts[0] === 'users' && parts.length <= 2) {
        return await handleUsers(req, res, ctx, config, parts[1], auth);
      }

      if (parts[0] === 'files' && parts.length <= 3) {
        return await handleFiles(req, res, ctx, config, parts.slice(1), auth, searchParams, json);
      }

      if (parts[0] === 'data' && (parts.length === 2 || parts.length === 3)) {
        return await handleData(req, res, ctx, config, parts[1], parts[2], auth, searchParams);
      }

      throw new HttpError(404, 'Unknown API endpoint.');
    } catch (error) {
      if (error instanceof HttpError) {
        return json(res, error.status, { error: error.message, code: error.code });
      }

      if (error instanceof ValidationError) {
        return json(res, 400, { error: error.message, code: 'invalid' });
      }

      if (error?.code === '42P01') {
        return json(res, 404, { error: 'This app has no backend yet.', code: 'no_backend' });
      }

      console.error('API error', req.method, req.url, error);

      return json(res, 500, { error: 'Something went wrong.' });
    }
  }

  // Connectors check sign-in the same way the API does.
  handleApi.currentUser = currentUser;
  handleApi.loadConfig = loadConfig;

  return handleApi;
}

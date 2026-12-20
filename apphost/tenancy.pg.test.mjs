import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, test } from 'node:test';
import postgres from 'postgres';
import { appAddressConfig } from './app-address.mjs';
import { createHost } from './host.mjs';

/*
 * Cross-tenant isolation on the app host, against a real database, on the
 * shared origin (paths) and with each app on its own address (Host headers): a session, record, file, user or invite of one app is never usable
 * through another app's backend (or the other environment of the same app).
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database (the app
 * host tables in it are dropped and recreated):
 *   TEST_DATABASE_URL=postgres://localhost/apphost_test node --test
 */

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the cross-tenant tests';
const STUDIO = 'https://studio.example.com';

let sql;
let server;
let base;
let ownServer;
let ownPort;
const apps = {};
const DOMAIN = 'apps.example.com';

const CONFIG = {
  roles: ['admin', 'member'],
  signup: { enabled: true, firstUserRole: 'admin', role: 'member' },
  collections: {
    notes: {
      fields: { title: 'string!' },
      rules: { read: ['users'], create: ['users'], update: ['owner'], delete: ['owner'] },
    },
  },
  files: { read: ['users'], upload: ['users'], delete: ['owner'] },
};

async function schema() {
  await sql.unsafe(`
    drop table if exists app_invites, app_files, team_app_signins, app_records, app_sessions, app_users,
      studio_app_backends, studio_app_envs, studio_app_files, studio_app_releases, studio_apps, team_audit cascade;
    create table studio_apps (id uuid primary key default gen_random_uuid(), project_id text not null unique,
      slug text not null unique, name text not null);
    create table studio_app_releases (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, number int not null, backend jsonb);
    create table studio_app_files (release_id uuid not null references studio_app_releases(id) on delete cascade,
      path text not null, content_type text not null, content bytea not null, primary key (release_id, path));
    create table studio_app_envs (app_id uuid not null references studio_apps(id) on delete cascade, env text not null,
      release_id uuid not null references studio_app_releases(id), primary key (app_id, env));
    create table studio_app_backends (app_id uuid primary key references studio_apps(id) on delete cascade,
      config jsonb not null);
    create table app_users (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null, email text not null,
      name text not null default '', password_hash text not null, role text not null,
      disabled boolean not null default false, created_at timestamptz not null default now(),
      last_login_at timestamptz, unique (app_id, env, email));
    create table app_sessions (token_hash text primary key,
      user_id uuid not null references app_users(id) on delete cascade,
      created_at timestamptz not null default now(), expires_at timestamptz not null);
    create table app_records (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null,
      collection text not null, owner_id uuid references app_users(id) on delete set null, data jsonb not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create table team_app_signins (id uuid primary key default gen_random_uuid(), code_hash text unique,
      challenge text unique, user_id uuid not null, app_id uuid not null, env text not null,
      expires_at timestamptz not null, used_at timestamptz);
    create table app_files (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null,
      owner_id uuid references app_users(id) on delete set null, name text not null, type text not null,
      size integer not null, public boolean not null default false, data bytea not null,
      created_at timestamptz not null default now());
    create table app_invites (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null, email text not null,
      role text not null, app_name text not null default '', token_hash text not null unique,
      expires_at timestamptz not null, accepted_at timestamptz, revoked_at timestamptz,
      user_id uuid references app_users(id) on delete set null);
    create table team_audit (id bigserial primary key, actor_email text, action text not null, target text);
  `);
}

async function publish(slug) {
  const [app] =
    await sql`insert into studio_apps (project_id, slug, name) values (${slug}, ${slug}, ${slug}) returning id`;
  const [release] = await sql`
    insert into studio_app_releases (app_id, number, backend) values (${app.id}, 1, ${sql.json(CONFIG)}) returning id`;
  await sql`
    insert into studio_app_files (release_id, path, content_type, content)
    values (${release.id}, 'index.html', 'text/html; charset=utf-8', ${Buffer.from('<html><head></head><body>hi</body></html>')}),
           (${release.id}, 'sw.js', 'text/javascript', ${Buffer.from('self.onfetch = () => {}')})`;
  await sql`insert into studio_app_envs (app_id, env, release_id) values (${app.id}, 'prod', ${release.id}), (${app.id}, 'dev', ${release.id})`;
  await sql`insert into studio_app_backends (app_id, config) values (${app.id}, ${sql.json(CONFIG)})`;

  return app.id;
}

function call(path, { method = 'GET', token, cookie, body, headers = {} } = {}) {
  return fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function signup(slug, email) {
  const response = await call(`/${slug}/_api/auth/signup`, {
    method: 'POST',
    body: { email, password: 'correct horse battery' },
  });
  assert.equal(response.status, 201, `${slug} signup`);

  return { ...(await response.json()), setCookie: response.headers.get('set-cookie') };
}

before(async () => {
  if (!url) {
    return;
  }

  sql = postgres(url, { max: 4, onnotice: () => undefined });
  await schema();
  apps.alpha = await publish('alpha');
  apps.beta = await publish('beta');

  server = http.createServer(createHost(sql, { masterKey: 'k'.repeat(40), studioOrigin: STUDIO }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  apps.alphaAdmin = await signup('alpha', 'ann@alpha.test');
  apps.betaAdmin = await signup('beta', 'bob@beta.test');

  // The same database served with each app on its own address (APP_HOST_DOMAIN).
  ownServer = http.createServer(
    createHost(sql, {
      masterKey: 'k'.repeat(40),
      studioOrigin: STUDIO,
      addresses: appAddressConfig({ APP_HOST_DOMAIN: DOMAIN }),
    }),
  );
  await new Promise((resolve) => ownServer.listen(0, '127.0.0.1', resolve));
  ownPort = ownServer.address().port;
});

after(async () => {
  server?.close();
  ownServer?.close();
  await sql?.end({ timeout: 2 });
});

test('session cookies are scoped to the app path, HttpOnly, SameSite', { skip }, () => {
  const cookie = apps.alphaAdmin.setCookie;
  assert.match(cookie, /; Path=\/alpha\/;/);
  assert.match(cookie, /; HttpOnly;/);
  assert.match(cookie, /; SameSite=Lax;/);
  // Plain http on 127.0.0.1 (local development) is the only case without Secure.
  assert.doesNotMatch(cookie, /Secure/);
});

test('cookies are Secure everywhere but local http', { skip }, async () => {
  const response = await call('/alpha/_api/auth/signup', {
    method: 'POST',
    body: { email: 'secure@alpha.test', password: 'correct horse battery' },
    headers: { 'X-Forwarded-Proto': 'https' },
  });
  assert.match(response.headers.get('set-cookie'), /; Path=\/alpha\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
});

test("one app's session is not a session in another app or environment", { skip }, async () => {
  const token = apps.alphaAdmin.token;
  const cookie = apps.alphaAdmin.setCookie.split(';')[0];

  assert.equal((await call('/alpha/_api/auth/me', { token })).status, 200);
  assert.equal((await call('/beta/_api/auth/me', { token })).status, 401);
  assert.equal((await call('/beta/_api/auth/me', { cookie })).status, 401);
  assert.equal((await call('/_dev/alpha/_api/auth/me', { token })).status, 401);
  assert.equal((await call('/beta/_api/users', { token })).status, 401);
});

test('records of another app cannot be listed, read, changed or deleted', { skip }, async () => {
  const created = await call('/beta/_api/data/notes', {
    method: 'POST',
    token: apps.betaAdmin.token,
    body: { title: 'beta secret' },
  });
  assert.equal(created.status, 201);
  const record = await created.json();
  const alpha = apps.alphaAdmin.token;

  const list = await (await call('/alpha/_api/data/notes', { token: alpha })).json();
  assert.equal(list.items.length, 0);
  assert.equal((await call(`/alpha/_api/data/notes/${record.id}`, { token: alpha })).status, 404);
  assert.equal(
    (await call(`/alpha/_api/data/notes/${record.id}`, { method: 'PATCH', token: alpha, body: { title: 'pwned' } }))
      .status,
    404,
  );
  assert.equal((await call(`/alpha/_api/data/notes/${record.id}`, { method: 'DELETE', token: alpha })).status, 404);

  // With beta's URL but alpha's session: not signed in there.
  assert.equal((await call(`/beta/_api/data/notes/${record.id}`, { token: alpha })).status, 401);

  const [row] = await sql`select data from app_records where id = ${record.id}`;
  assert.equal(row.data.title, 'beta secret');
});

test('files of another app cannot be listed, read through any link, or deleted', { skip }, async () => {
  const uploaded = await call('/beta/_api/files?name=plan.txt', {
    method: 'POST',
    token: apps.betaAdmin.token,
    body: 'beta private file',
  });
  assert.equal(uploaded.status, 201);
  const file = await uploaded.json();
  const alpha = apps.alphaAdmin.token;
  const signed = new URL(file.url);

  assert.equal((await (await call('/alpha/_api/files', { token: alpha })).json()).items.length, 0);
  assert.equal((await call(`/alpha/_api/files/${file.id}`, { token: alpha })).status, 404);
  assert.equal((await call(`/alpha/_api/files/${file.id}/plan.txt${signed.search}`, { token: alpha })).status, 404);
  assert.equal((await call(`/alpha/_api/files/${file.id}`, { method: 'DELETE', token: alpha })).status, 404);

  // The signed link works where it was issued, as a sandboxed download.
  const own = await call(`${signed.pathname}${signed.search}`);
  assert.equal(own.status, 200);
  assert.match(own.headers.get('content-disposition'), /^attachment;/);
  assert.match(own.headers.get('content-security-policy'), /^sandbox;/);
  assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
});

test('users of another app cannot be seen or changed by its admins', { skip }, async () => {
  const alpha = apps.alphaAdmin.token;
  const users = await (await call('/alpha/_api/users', { token: alpha })).json();
  assert.ok(users.items.every((user) => user.email.endsWith('@alpha.test')));

  const betaUser = apps.betaAdmin.user.id;
  assert.equal(
    (await call(`/alpha/_api/users/${betaUser}`, { method: 'PATCH', token: alpha, body: { disabled: true } })).status,
    404,
  );

  const [row] = await sql`select disabled from app_users where id = ${betaUser}`;
  assert.equal(row.disabled, false);
});

test('an invite to one app cannot be viewed or redeemed through another', { skip }, async () => {
  const token = crypto.randomBytes(24).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  await sql`
    insert into app_invites (app_id, env, email, role, app_name, token_hash, expires_at)
    values (${apps.beta}, 'prod', 'new@beta.test', 'member', 'beta', ${hash}, now() + interval '1 day')`;

  assert.equal((await call(`/alpha/_api/auth/invite?token=${token}`)).status, 410);
  assert.equal((await call(`/_dev/beta/_api/auth/invite?token=${token}`)).status, 410);

  const form = new URLSearchParams({ token, password: 'correct horse battery' }).toString();
  const redeem = await call('/alpha/_api/auth/invite', {
    method: 'POST',
    body: form,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.notEqual(redeem.status, 303);

  const [row] = await sql`select accepted_at from app_invites where token_hash = ${hash}`;
  assert.equal(row.accepted_at, null);
  assert.equal((await sql`select 1 from app_users where email = 'new@beta.test'`).length, 0);

  assert.equal((await call(`/beta/_api/auth/invite?token=${token}`)).status, 200);
});

test('app pages may be framed only by Devr, never by another app', { skip }, async () => {
  const response = await call('/alpha/');
  const csp = response.headers.get('content-security-policy');

  assert.equal(response.status, 200);
  assert.match(csp, new RegExp(`frame-ancestors ${STUDIO};`));
  assert.doesNotMatch(csp, /'self'.*;.*object-src|frame-ancestors[^;]*'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('a service worker can only be registered inside the app path', { skip }, async () => {
  const sw = { 'Service-Worker': 'script' };

  // At the host root (through the Referer fallback) it would control every app.
  const root = await call('/sw.js', { headers: { ...sw, Referer: `${base}/alpha/` } });
  assert.equal(root.status, 403);
  assert.equal((await call('/_dev/sw.js', { headers: sw })).status, 403);
  assert.equal((await call('/alpha/_api/auth/me', { headers: sw })).status, 401);

  const own = await call('/alpha/sw.js', { headers: sw });
  assert.equal(own.status, 200);

  // Without the header the Referer fallback still serves absolute asset URLs.
  assert.equal((await call('/sw.js', { headers: { Referer: `${base}/alpha/` } })).status, 200);
});

/* ---------- each app on its own address (APP_HOST_DOMAIN) ---------- */

/** A request to the own-address host with a given Host header (fetch can't set Host). */
function onHost(host, path, { method = 'GET', token, cookie, body, headers = {} } = {}) {
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: ownPort,
        path,
        method,
        headers: {
          Host: host,
          // As behind the TLS-terminating proxy in production.
          'X-Forwarded-Proto': 'https',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(payload === undefined
            ? {}
            : { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' }),
          ...headers,
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          resolve({ status: response.statusCode, headers: response.headers, text, json: () => JSON.parse(text) });
        });
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
}

const ALPHA = `alpha.${DOMAIN}`;
const ALPHA_DEV = `alpha--dev.${DOMAIN}`;
const BETA = `beta.${DOMAIN}`;

async function ownSignup(host, email) {
  const response = await onHost(host, '/_api/auth/signup', {
    method: 'POST',
    body: { email, password: 'correct horse battery' },
    headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' },
  });
  assert.equal(response.status, 201, `${host} signup`);

  return { ...response.json(), setCookie: String(response.headers['set-cookie']) };
}

test('own address: apps are served by Host, at "/"', { skip }, async () => {
  const prod = await onHost(ALPHA, '/');
  assert.equal(prod.status, 200);
  assert.match(prod.text, /<base href="\/">/);
  assert.match(prod.text, /"app":"alpha","env":"prod"/);

  const dev = await onHost(ALPHA_DEV, '/some/route');
  assert.equal(dev.status, 200);
  assert.match(dev.text, /"env":"dev"/);
  assert.equal(dev.headers['x-robots-tag'], 'noindex');

  // Frame-ancestors is still only Devr.
  assert.match(prod.headers['content-security-policy'], new RegExp(`frame-ancestors ${STUDIO};`));

  assert.equal((await onHost(`nothing.${DOMAIN}`, '/')).status, 404);
});

test('own address: unknown hosts are refused', { skip }, async () => {
  for (const host of ['evil.example.com', `a.b.${DOMAIN}`, `bad_slug.${DOMAIN}`, '127.0.0.1']) {
    const response = await onHost(host, '/');
    assert.equal(response.status, 421, host);
  }

  assert.equal((await onHost('evil.example.com', '/_api/auth/me')).status, 421);

  // Health checks answer whatever the Host.
  assert.equal((await onHost('healthcheck.railway.app', '/healthz')).status, 200);
});

test('own address: the bare domain is a landing page and moves old addresses with a 301', { skip }, async () => {
  const landing = await onHost(DOMAIN, '/');
  assert.equal(landing.status, 200);
  assert.match(landing.text, /Devr/);

  const moved = await onHost(DOMAIN, '/_dev/alpha/list/7?x=1');
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.location, `https://${ALPHA_DEV}/list/7?x=1`);

  const prod = await onHost(DOMAIN, '/alpha');
  assert.equal(prod.status, 301);
  assert.equal(prod.headers.location, `https://${ALPHA}/`);

  // An old API call keeps its method (and is not answered on the bare domain).
  const api = await onHost(DOMAIN, '/alpha/_api/auth/signin', { method: 'POST', body: {} });
  assert.equal(api.status, 308);
  assert.equal(api.headers.location, `https://${ALPHA}/_api/auth/signin`);

  assert.equal((await onHost(DOMAIN, '/Not_An_App/')).status, 404);
  assert.equal((await onHost(DOMAIN, '/sw.js', { headers: { 'Service-Worker': 'script' } })).status, 403);
});

test('own address: session cookies are host-only with the __Host- prefix', { skip }, async () => {
  apps.ownAlpha = await ownSignup(ALPHA, 'ann@own-alpha.test');
  const cookie = apps.ownAlpha.setCookie;

  assert.match(cookie, /^__Host-studio_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.doesNotMatch(cookie, /Domain=/i);

  const dev = await ownSignup(ALPHA_DEV, 'ann@own-alpha-dev.test');
  assert.match(dev.setCookie, /^__Host-studio_dev_session=[^;]+; Path=\/;/);
});

test("own address: app A's cookie is not accepted by app B, nor from app B's pages", { skip }, async () => {
  apps.ownAlpha ??= await ownSignup(ALPHA, 'ann2@own-alpha.test');
  const cookie = apps.ownAlpha.setCookie.split(';')[0];
  const fromOwnPage = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' };

  assert.equal((await onHost(ALPHA, '/_api/auth/me', { cookie, headers: fromOwnPage })).status, 200);

  // Sent to another app (a browser would not: the cookie is host-only) it is still no session there.
  assert.equal((await onHost(BETA, '/_api/auth/me', { cookie, headers: fromOwnPage })).status, 401);
  assert.equal((await onHost(ALPHA_DEV, '/_api/auth/me', { cookie, headers: fromOwnPage })).status, 401);
  assert.equal((await onHost(BETA, '/_api/auth/me', { token: apps.ownAlpha.token })).status, 401);

  // Script on beta's pages calling alpha's backend: same site, so the browser sends alpha's cookie, but it is ignored.
  const fromBeta = { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', Origin: `https://${BETA}` };
  assert.equal((await onHost(ALPHA, '/_api/auth/me', { cookie, headers: fromBeta })).status, 401);

  const write = await onHost(ALPHA, '/_api/data/notes', {
    method: 'POST',
    cookie,
    body: { title: 'from beta' },
    headers: { ...fromBeta, 'X-Studio': '1' },
  });
  assert.equal(write.status, 401);
  assert.equal((await sql`select 1 from app_records where data->>'title' = 'from beta'`).length, 0);

  // Following a link to alpha (a navigation) still carries the session.
  assert.equal(
    (await onHost(ALPHA, '/_api/auth/me', { cookie, headers: { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate' } }))
      .status,
    200,
  );

  // The old path-scoped cookie (shared origin) means nothing on the own address: people sign in again.
  const oldCookie = apps.alphaAdmin.setCookie.split(';')[0];
  assert.equal((await onHost(ALPHA, '/_api/auth/me', { cookie: oldCookie })).status, 401);
});

test('own address: records stay in their app and environment', { skip }, async () => {
  apps.ownAlpha ??= await ownSignup(ALPHA, 'ann3@own-alpha.test');
  const token = apps.ownAlpha.token;
  const created = await onHost(ALPHA, '/_api/data/notes', { method: 'POST', token, body: { title: 'alpha own' } });
  assert.equal(created.status, 201);
  const record = created.json();

  assert.equal((await onHost(ALPHA, `/_api/data/notes/${record.id}`, { token })).status, 200);
  // Not there: another app's backend has no such record (and no such session).
  assert.equal((await onHost(BETA, `/_api/data/notes/${record.id}`, { token })).status, 404);
  assert.equal((await onHost(BETA, '/_api/auth/me', { token })).status, 401);
  assert.ok([401, 404].includes((await onHost(ALPHA_DEV, `/_api/data/notes/${record.id}`, { token })).status));
});

test('own address: service workers are allowed inside an app, never on the bare domain', { skip }, async () => {
  const sw = { 'Service-Worker': 'script' };

  assert.equal((await onHost(ALPHA, '/sw.js', { headers: sw })).status, 200);
  // Backend paths answer JSON, never a script.
  assert.notEqual((await onHost(ALPHA, '/_api/sw.js', { headers: sw })).status, 200);
  assert.notEqual((await onHost(ALPHA, '/_connect/sw.js', { headers: sw })).status, 200);
  assert.equal((await onHost(DOMAIN, '/sw.js', { headers: sw })).status, 403);
});

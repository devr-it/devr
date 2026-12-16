import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import postgres from 'postgres';
import { appAddressConfig } from './app-address.mjs';
import { createHost } from './host.mjs';
import { createTenancy, orgOfApp, TENANT_ROLE, tenantRoleUsable } from './tenancy.mjs';

/*
 * Organizations on the app host, against a real database with the same
 * row-level security as the Studio's schema (app/lib/.server/team/org-schema.ts):
 * org_id on every table, FORCE ROW LEVEL SECURITY, the devr_tenant role. Two
 * apps in two organizations; the host serves each request inside its app's
 * organization, so nothing of the other organization is readable even by id,
 * and even by a query that forgets its app filter.
 *
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database (it uses
 * its own schema, devr_orgs_host_test, dropped and recreated; the cluster gets
 * the devr_tenant role if it lacks it):
 *   TEST_DATABASE_URL=postgres://localhost/apphost_test node --test
 */

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the organization tests';
const SCHEMA = 'devr_orgs_host_test';
const STUDIO = 'https://studio.example.com';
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

// Same expression as org-schema.ts (devr_apply_tenancy).
const POLICY = `((org_id = current_setting('devr.org_id', true)) or (current_setting('devr.system', true) = 'on'))`;
const ORG_DEFAULT = `nullif(current_setting('devr.org_id', true), '')`;

const TABLES = [
  'studio_apps',
  'studio_app_releases',
  'studio_app_files',
  'studio_app_envs',
  'studio_app_backends',
  'app_users',
  'app_sessions',
  'app_records',
  'team_app_signins',
  'app_files',
  'app_invites',
  'team_audit',
  'workspace_prefs',
];

let owner;
let tenancy;
let server;
let base;
let ownServer;
let ownPort;

const apps = {};

async function schema() {
  await owner.unsafe(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = '${TENANT_ROLE}') then create role ${TENANT_ROLE} nologin; end if;
    end $$;
    drop schema if exists ${SCHEMA} cascade;
    create schema ${SCHEMA};
    set search_path to ${SCHEMA};
    create table studio_apps (id uuid primary key default gen_random_uuid(), project_id text not null unique,
      slug text not null unique, name text not null, remixable boolean not null default false);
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
    create table team_audit (id bigserial primary key, actor_email text, action text not null, target text, detail jsonb);
    create table workspace_prefs (id smallint not null default 1, made_with_badge boolean not null default true);
  `);

  for (const table of TABLES) {
    await owner.unsafe(`
      alter table ${table} add column org_id text not null default ${ORG_DEFAULT};
      create index on ${table} (org_id);
      alter table ${table} enable row level security;
      alter table ${table} force row level security;
      create policy devr_tenant_v1 on ${table} using ${POLICY} with check ${POLICY};
    `);
  }

  await owner.unsafe(`
    grant usage on schema ${SCHEMA} to ${TENANT_ROLE};
    grant select, insert, update, delete on all tables in schema ${SCHEMA} to ${TENANT_ROLE};
    grant usage, select, update on all sequences in schema ${SCHEMA} to ${TENANT_ROLE};
  `);
}

/** Publishes an app in an organization, on the system path as the Studio would. */
async function publish(org, slug) {
  return owner.begin(async (tx) => {
    await tx`select set_config('devr.system', 'on', true)`;

    const [app] = await tx`
      insert into studio_apps (org_id, project_id, slug, name) values (${org}, ${slug}, ${slug}, ${slug}) returning id`;
    const [release] = await tx`
      insert into studio_app_releases (org_id, app_id, number, backend)
      values (${org}, ${app.id}, 1, ${tx.json(CONFIG)}) returning id`;
    await tx`
      insert into studio_app_files (org_id, release_id, path, content_type, content)
      values (${org}, ${release.id}, 'index.html', 'text/html; charset=utf-8',
        ${Buffer.from(`<html><head></head><body>${slug} home</body></html>`)})`;
    await tx`
      insert into studio_app_envs (org_id, app_id, env, release_id)
      values (${org}, ${app.id}, 'prod', ${release.id}), (${org}, ${app.id}, 'dev', ${release.id})`;
    await tx`insert into studio_app_backends (org_id, app_id, config) values (${org}, ${app.id}, ${tx.json(CONFIG)})`;

    return app.id;
  });
}

/** A request to the shared origin, or (with host) to the own-address server: fetch cannot set Host. */
function call(path, { method = 'GET', token, body, host, headers = {} } = {}) {
  const allHeaders = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body === undefined ? {} : { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' }),
    ...headers,
  };

  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);

  if (!host) {
    return fetch(`${base}${path}`, { method, redirect: 'manual', headers: allHeaders, body: payload });
  }

  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: ownPort, path, method, headers: { ...allHeaders, Host: host } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, text: async () => text, json: async () => JSON.parse(text) });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function signup(slug, email) {
  const response = await call(`/${slug}/_api/auth/signup`, {
    method: 'POST',
    body: { email, password: 'correct horse battery' },
  });
  assert.equal(response.status, 201, `${slug} signup`);

  return response.json();
}

before(async () => {
  if (!url) {
    return;
  }

  owner = postgres(url, { max: 2, onnotice: () => undefined, connection: { search_path: SCHEMA } });
  await schema();

  // The role is detected the way server.mjs does it.
  assert.equal(await tenantRoleUsable(owner), true);

  tenancy = createTenancy(
    (connection) =>
      postgres(url, { max: 2, onnotice: () => undefined, connection: { ...connection, search_path: SCHEMA } }),
    { role: true, maxOrgPools: 1 },
  );

  apps.alpha = await publish('org-a', 'alpha');
  apps.beta = await publish('org-b', 'beta');

  // Org A hides the badge; org B leaves it on.
  await owner.begin(async (tx) => {
    await tx`select set_config('devr.system', 'on', true)`;
    await tx`insert into workspace_prefs (org_id, id, made_with_badge) values ('org-a', 1, false), ('org-b', 1, true)`;
  });

  const options = { masterKey: 'k'.repeat(40), studioOrigin: STUDIO, tenancy };
  server = http.createServer(createHost(tenancy.sql, options));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  ownServer = http.createServer(
    createHost(tenancy.sql, { ...options, addresses: appAddressConfig({ APP_HOST_DOMAIN: DOMAIN }) }),
  );
  await new Promise((resolve) => ownServer.listen(0, '127.0.0.1', resolve));
  ownPort = ownServer.address().port;

  apps.alphaAdmin = await signup('alpha', 'ann@alpha.example.com');
  apps.betaAdmin = await signup('beta', 'bob@beta.example.com');
});

after(async () => {
  server?.close();
  ownServer?.close();
  await tenancy?.end({ timeout: 2 });
  await owner?.unsafe(`drop schema if exists ${SCHEMA} cascade`).catch(() => undefined);
  await owner?.end({ timeout: 2 });
});

test('rows written through an app carry its organization', { skip }, async () => {
  const rows = await owner.begin(async (tx) => {
    await tx`select set_config('devr.system', 'on', true)`;
    return tx`select email, org_id from app_users order by email`;
  });

  assert.deepEqual(
    rows.map((row) => [row.email, row.org_id]),
    [
      ['ann@alpha.example.com', 'org-a'],
      ['bob@beta.example.com', 'org-b'],
    ],
  );
});

test("an app's pages and settings come from its own organization", { skip }, async () => {
  const alpha = await (await call('/alpha/')).text();
  const beta = await (await call('/beta/')).text();

  assert.match(alpha, /alpha home/);
  assert.doesNotMatch(alpha, /Made with Devr/);
  assert.match(beta, /beta home/);
  assert.match(beta, /Made with Devr/);

  // Own addresses, too (one pool at a time here, so organizations take turns on it).
  assert.match(await (await call('/', { host: `alpha.${DOMAIN}` })).text(), /alpha home/);
  assert.match(await (await call('/', { host: `beta.${DOMAIN}` })).text(), /beta home/);
});

test("org A's app never reaches org B's records, files, users or sessions, even by id", { skip }, async () => {
  const created = await call('/beta/_api/data/notes', {
    method: 'POST',
    token: apps.betaAdmin.token,
    body: { title: 'beta secret' },
  });
  assert.equal(created.status, 201);

  const record = await created.json();

  const file = await (
    await call('/beta/_api/files?name=plan.txt', { method: 'POST', token: apps.betaAdmin.token, body: 'beta file' })
  ).json();

  const alpha = apps.alphaAdmin.token;

  assert.equal((await (await call('/alpha/_api/data/notes', { token: alpha })).json()).items.length, 0);
  assert.equal((await call(`/alpha/_api/data/notes/${record.id}`, { token: alpha })).status, 404);
  assert.equal((await call(`/alpha/_api/files/${file.id}`, { token: alpha })).status, 404);
  assert.equal(
    (await call(`/alpha/_api/users/${apps.betaAdmin.user.id}`, { method: 'PATCH', token: alpha, body: {} })).status,
    404,
  );

  // B's session token is no session in A, and not by its own host either.
  assert.equal((await call('/alpha/_api/auth/me', { token: apps.betaAdmin.token })).status, 401);
  assert.equal((await call('/_api/auth/me', { host: `alpha.${DOMAIN}`, token: apps.betaAdmin.token })).status, 401);
});

test('a query that forgets its app filter still sees only its organization', { skip }, async () => {
  const inA = await tenancy.run(
    'org-a',
    () => tenancy.sql`select org_id from app_records union all
    select org_id from app_users union all select org_id from app_sessions union all select org_id from app_files
    union all select org_id from studio_apps union all select org_id from studio_app_files`,
  );

  assert.ok(inA.length > 0);
  assert.ok(inA.every((row) => row.org_id === 'org-a'));

  // Writing into another organization is refused.
  await assert.rejects(
    tenancy.run(
      'org-a',
      () => tenancy.sql`
        insert into app_records (org_id, app_id, env, collection, data)
        values ('org-b', ${apps.beta}, 'prod', 'notes', '{}')`,
    ),
    /row-level security/,
  );
});

test('outside any organization nothing is visible and nothing can be written', { skip }, async () => {
  for (const table of TABLES) {
    const [{ count }] = await tenancy.sql`select count(*)::int as count from ${tenancy.sql(table)}`;
    assert.equal(count, 0, table);
  }

  await assert.rejects(tenancy.sql`insert into team_audit (action) values ('x')`, /null value|row-level security/);

  // An invalid organization id is the same as none.
  const [{ count }] = await tenancy.run("org-a' or 1=1 --", () => tenancy.sql`select count(*)::int from studio_apps`);
  assert.equal(count, 0);
});

test('unknown apps and hosts get nothing', { skip }, async () => {
  assert.equal((await call('/nope/')).status, 404);
  assert.equal((await call('/nope/_api/data/notes')).status, 404);
  assert.equal((await call('/', { host: `nope.${DOMAIN}` })).status, 404);
  assert.equal((await call('/', { host: 'elsewhere.example.com' })).status, 421);
});

test('the system lookup returns only the organization of an app', { skip }, async () => {
  assert.equal(await orgOfApp(tenancy.system, { slug: 'alpha' }), 'org-a');
  assert.equal(await orgOfApp(tenancy.system, { appId: apps.beta }), 'org-b');
  assert.equal(await orgOfApp(tenancy.system, { slug: 'nope' }), null);
  assert.equal(await orgOfApp(tenancy.system, { appId: 'not-a-uuid' }), null);
});

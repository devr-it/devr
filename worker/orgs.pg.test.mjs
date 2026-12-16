import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import postgres from 'postgres';
import { enqueueJob, runNext, sqlJobQueue } from '../app/lib/.server/infra/jobs.ts';
import { createTenancy, TENANT_ROLE, tenantRoleUsable } from '../apphost/tenancy.mjs';

/*
 * Organizations in the worker, against a real database with the same row-level
 * security as the Studio's schema (org-schema.ts): jobs are claimed on the
 * system path, and each job's work runs scoped to its own organization, so a
 * job of org B never reads org A's keys or hosting settings, even without a
 * filter. Uses its own schema (dropped and recreated):
 *   TEST_DATABASE_URL=postgres://localhost/devr_worker_test node --test
 */

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the organization tests';
const SCHEMA = 'devr_orgs_worker_test';
const quiet = { warn() {}, error() {} };

const POLICY = `((org_id = current_setting('devr.org_id', true)) or (current_setting('devr.system', true) = 'on'))`;
const ORG_DEFAULT = `nullif(current_setting('devr.org_id', true), '')`;

let owner;
let tenancy;

before(async () => {
  if (!url) {
    return;
  }

  owner = postgres(url, { max: 2, onnotice: () => undefined, connection: { search_path: SCHEMA } });
  await owner.unsafe(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = '${TENANT_ROLE}') then create role ${TENANT_ROLE} nologin; end if;
    end $$;
    drop schema if exists ${SCHEMA} cascade;
    create schema ${SCHEMA};
    set search_path to ${SCHEMA};
    create table studio_apps (id uuid primary key default gen_random_uuid(), org_id text not null default ${ORG_DEFAULT});
    create table devr_jobs (
      id uuid primary key default gen_random_uuid(), org_id text not null default ${ORG_DEFAULT},
      kind text not null, project_id text, dedupe_key text, status text not null default 'queued',
      attempts integer not null default 0, max_attempts integer not null default 8,
      run_after timestamptz not null default now(), locked_until timestamptz, locked_by text,
      payload jsonb not null default '{}'::jsonb, last_error text, created_by uuid,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      finished_at timestamptz);
    create unique index devr_jobs_dedupe on devr_jobs (dedupe_key) where status = 'queued' and dedupe_key is not null;
    create table workspace_settings (org_id text not null default ${ORG_DEFAULT}, name text not null,
      value_encrypted text not null, primary key (org_id, name));
    create table devr_workers (id text primary key, seen_at timestamptz not null default now(), version text);
  `);

  for (const table of ['studio_apps', 'devr_jobs', 'workspace_settings']) {
    await owner.unsafe(`
      alter table ${table} enable row level security; alter table ${table} force row level security;
      create policy devr_tenant_v1 on ${table} using ${POLICY} with check ${POLICY};`);
  }

  await owner.unsafe(`
    alter table devr_workers enable row level security; alter table devr_workers force row level security;
    create policy devr_tenant_v1 on devr_workers using (current_setting('devr.system', true) = 'on')
      with check (current_setting('devr.system', true) = 'on');
    grant usage on schema ${SCHEMA} to ${TENANT_ROLE};
    grant select, insert, update, delete on all tables in schema ${SCHEMA} to ${TENANT_ROLE};`);

  assert.equal(await tenantRoleUsable(owner), true);

  tenancy = createTenancy(
    (connection) =>
      postgres(url, { max: 2, onnotice: () => undefined, connection: { ...connection, search_path: SCHEMA } }),
    { role: true, name: 'devr-worker-test' },
  );

  await owner.begin(async (tx) => {
    await tx`select set_config('devr.system', 'on', true)`;
    await tx`
      insert into workspace_settings (org_id, name, value_encrypted)
      values ('org-a', 'RAILWAY_API_TOKEN', 'token-of-a'), ('org-b', 'RAILWAY_API_TOKEN', 'token-of-b')`;
  });
});

after(async () => {
  await tenancy?.end({ timeout: 2 });
  await owner?.unsafe(`drop schema if exists ${SCHEMA} cascade`).catch(() => undefined);
  await owner?.end({ timeout: 2 });
});

test('a job enqueued in an organization carries it, and runs scoped to it', { skip }, async () => {
  await tenancy.run('org-a', () => enqueueJob(tenancy.sql, { kind: 'sync-dev', projectId: 'pa' }));
  await tenancy.run('org-b', () => enqueueJob(tenancy.sql, { kind: 'sync-dev', projectId: 'pb' }));

  const seen = [];

  const handlers = {
    'sync-dev': async (job) => {
      // No filter on purpose: row-level security alone keeps the other organization out.
      const rows = await tenancy.sql`select org_id, value_encrypted from workspace_settings`;
      seen.push({ project: job.projectId, org: job.orgId, keys: rows.map((row) => row.value_encrypted) });
    },
  };

  const queue = sqlJobQueue(tenancy.system);
  const options = { workerId: 'w', logger: quiet, inScope: (job, fn) => tenancy.run(job.orgId, fn) };

  assert.equal(await runNext(queue, handlers, options), true);
  assert.equal(await runNext(queue, handlers, options), true);
  assert.equal(await runNext(queue, handlers, options), false);

  seen.sort((a, b) => a.project.localeCompare(b.project));
  assert.deepEqual(seen, [
    { project: 'pa', org: 'org-a', keys: ['token-of-a'] },
    { project: 'pb', org: 'org-b', keys: ['token-of-b'] },
  ]);
});

test('outside a job nothing is visible, and a job cannot write into another organization', { skip }, async () => {
  const [{ count }] = await tenancy.sql`select count(*)::int as count from workspace_settings`;
  assert.equal(count, 0);

  await assert.rejects(
    tenancy.run(
      'org-b',
      () => tenancy.sql`insert into workspace_settings (org_id, name, value_encrypted) values ('org-a', 'X', 'y')`,
    ),
    /row-level security/,
  );

  // The system path sees the queue of every organization (claiming), and only it may write heartbeats.
  const [{ jobs }] = await tenancy.system`select count(*)::int as jobs from devr_jobs`;
  assert.equal(jobs, 2);
  await assert.rejects(tenancy.run('org-a', () => tenancy.sql`insert into devr_workers (id) values ('w')`));
});

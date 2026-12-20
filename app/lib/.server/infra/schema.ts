import type { Sql } from '../team/sql.ts';

/*
 * Tables for per-app infrastructure. Created by the Studio's ensureSchema (under
 * advisory lock 727001) and by the worker at startup under the same lock, so
 * either service can start first. Idempotent DDL only.
 *
 * No foreign keys to team tables: an app's hosting must outlive its project row
 * so the delayed clean-up (7 days after archiving) can still find it.
 */
export async function ensureInfraSchema(tx: Sql): Promise<void> {
  await tx`
    create table if not exists project_infra (
      project_id text primary key,
      slug text not null,
      status text not null default 'queued'
        check (status in ('queued', 'provisioning', 'live', 'needs_attention', 'archived', 'deleted')),
      stage text not null default 'repo',
      db_kind text not null default 'postgres' check (db_kind in ('postgres', 'mysql', 'mongo', 'redis', 'none')),
      repo_owner text,
      repo_name text,
      repo_url text,
      railway_project_id text,
      railway_prod_env_id text,
      railway_dev_env_id text,
      railway_app_service_id text,
      railway_db_service_id text,
      dev_url text,
      live_url text,
      custom_domains jsonb not null default '[]'::jsonb,
      dev_sha text,
      live_sha text,
      deploy_status text,
      last_error text,
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      live_at timestamptz,
      archived_at timestamptz,
      delete_after timestamptz
    )`;

  await tx`
    create table if not exists infra_operations (
      project_id text not null,
      step text not null,
      status text not null check (status in ('intent', 'done')),
      result jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (project_id, step)
    )`;

  await tx`
    create table if not exists devr_jobs (
      id uuid primary key default gen_random_uuid(),
      kind text not null,
      project_id text,
      dedupe_key text,
      status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
      attempts integer not null default 0,
      max_attempts integer not null default 8,
      run_after timestamptz not null default now(),
      locked_until timestamptz,
      locked_by text,
      payload jsonb not null default '{}'::jsonb,
      last_error text,
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      finished_at timestamptz
    )`;

  // One waiting job per key: repeated requests (each build turn) fold into the waiting one.
  await tx`
    create unique index if not exists devr_jobs_dedupe on devr_jobs (dedupe_key)
    where status = 'queued' and dedupe_key is not null`;
  await tx`create index if not exists devr_jobs_ready on devr_jobs (run_after) where status in ('queued', 'running')`;
  await tx`create index if not exists devr_jobs_project on devr_jobs (project_id, created_at desc)`;

  /*
   * "Where your apps go": the workspace's default stack and GitHub code
   * settings (no secrets: tokens are workspace keys), and each project's own
   * slot choices plus the state of its latest code export.
   */
  await tx`
    create table if not exists workspace_hosting (
      id smallint primary key default 1 check (id = 1),
      stack jsonb,
      github jsonb not null default '{}'::jsonb,
      updated_by uuid,
      updated_at timestamptz not null default now()
    )`;

  await tx`
    create table if not exists project_hosting (
      project_id text primary key,
      stack_override jsonb not null default '{}'::jsonb,
      export_status text check (export_status in ('queued', 'publishing', 'published', 'failed')),
      export_where text,
      export_repo_url text,
      export_commit_url text,
      export_branch text,
      export_error text,
      exported_at timestamptz,
      updated_at timestamptz not null default now()
    )`;

  // Pick for me: the workspace's way of choosing ({strategy, mode}) and each app's own choice ('pick' | 'manual').
  await tx`alter table workspace_hosting add column if not exists choice jsonb`;
  await tx`alter table project_hosting add column if not exists choice text`;

  /*
   * Database updates (drizzle/*.sql names) Devr has sent to the live app,
   * so Publish can check only the new ones for data loss. Null: published
   * before this was recorded.
   */
  await tx`alter table project_infra add column if not exists applied_migrations jsonb`;

  // Servers stopped for a while without archiving the app (Devr Cloud).
  await tx`alter table project_infra add column if not exists paused_at timestamptz`;

  // Worker heartbeats, so the Studio can say when the background service is not running.
  await tx`
    create table if not exists devr_workers (
      id text primary key,
      seen_at timestamptz not null default now(),
      version text
    )`;

  // The last server errors (redacted), for Settings → Help; trimmed to 20 rows on every write.
  await tx`
    create table if not exists devr_error_log (
      id bigserial primary key,
      at timestamptz not null default now(),
      source text not null,
      message text not null
    )`;
}

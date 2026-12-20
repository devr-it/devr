import postgres from 'postgres';
import { ensureBackupTables } from './app-backups-sql';
import { applyTenancy, ensureOrganizations, tenantRoleStatus, type TenantRoleStatus } from './org-schema';
import {
  asSystem,
  currentScope,
  DEFAULT_ORG_ID,
  inOrg,
  scopeSettings,
  type SystemReason,
  type TenantScope,
} from './tenant';
import { ensureEmailSchema } from '~/lib/.server/email/schema';
import { ensureInfraSchema } from '~/lib/.server/infra/schema';
import { editionName } from '~/lib/edition';

/*
 * Team mode stores users, sessions and projects in Postgres.
 *
 * The server runs inside Cloudflare's workerd runtime, which does not allow a
 * socket opened during one request to be reused by another. Every request
 * therefore opens its own short-lived connection through `withSql`, which closes
 * it when the callback settles. At team scale (a handful of people) this costs
 * a few milliseconds per request and keeps the runtime rules satisfied.
 */

export type Sql = postgres.Sql<Record<string, never>>;

export interface TeamEnv {
  DATABASE_URL?: string;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_NAME?: string;

  /** Encrypts team-wide secrets at rest (deploy tokens, per-environment variables). */
  TEAM_SECRET_KEY?: string;

  /** The key being rotated away from: still read (never written) until scripts/rotate-secret.mjs has run. */
  TEAM_SECRET_KEY_PREVIOUS?: string;

  /** Public base URL of the app host service, e.g. https://studio-apps-production.up.railway.app */
  APP_HOST_URL?: string;

  /**
   * Gives each published app its own address: https://<slug>.<domain> and
   * https://<slug>--dev.<domain> (wildcard DNS and certificate). Unset: apps
   * share APP_HOST_URL's origin by path (only for trusted apps).
   */
  APP_HOST_DOMAIN?: string;
  [key: string]: unknown;
}

export function getTeamEnv(context: unknown): TeamEnv {
  return ((context as { cloudflare?: { env?: TeamEnv } } | undefined)?.cloudflare?.env ?? {}) as TeamEnv;
}

export function isTeamModeConfigured(env: TeamEnv): boolean {
  return typeof env.DATABASE_URL === 'string' && env.DATABASE_URL.length > 0;
}

let ready: Promise<TenantRoleStatus> | null = null;

/** Test hook: forget that the schema is ready (a spec that drops tables runs ensureSchema again). */
export function resetSchemaReady() {
  ready = null;
}

function connect(env: TeamEnv, connection?: Record<string, string>): Sql {
  return postgres(env.DATABASE_URL as string, {
    max: 1,
    connect_timeout: 10,
    idle_timeout: 5,
    onnotice: () => undefined,
    ...(connection ? { connection } : {}),
  }) as unknown as Sql;
}

/*
 * Schema changes run once per process on a connection of their own, as the
 * login role (the table owner) on the system path. They also find out whether
 * request connections can switch to the tenant role (see org-schema.ts).
 */
function schemaReadyFor(env: TeamEnv): Promise<TenantRoleStatus> {
  ready ??= (async () => {
    const sql = connect(env, { 'devr.system': 'on', application_name: 'devr-migrations' });

    try {
      await ensureSchema(sql, env);

      const status = await tenantRoleStatus(sql);

      if (!status.enforced) {
        const message =
          'Row-level security is not enforced: the database login bypasses it and the devr_tenant role could not be ' +
          'set up. Give the login CREATEROLE once, or connect with a role that does not bypass row-level security.';

        if (editionName(env) === 'cloud') {
          throw new Error(message);
        }

        console.error(message);
      }

      return status;
    } finally {
      await sql.end({ timeout: 2 }).catch(() => undefined);
    }
  })().catch((error) => {
    ready = null;
    throw error;
  });

  return ready;
}

/*
 * Every request connection carries its scope as startup settings, so they hold
 * for every query on it (and on a reconnect): the tenant role (row-level security
 * applies even when the login is a superuser), the organization, or the system flag.
 */
async function openScoped(env: TeamEnv, scope: TenantScope): Promise<Sql> {
  const status = await schemaReadyFor(env);
  const settings = scopeSettings(scope);

  const connection: Record<string, string> = {
    'devr.org_id': settings.orgId,
    'devr.system': settings.system,
    application_name: scope.kind === 'system' ? `devr-system:${scope.reason}` : 'devr',
  };

  if (status.role) {
    connection.role = status.role;
  }

  return connect(env, connection);
}

/**
 * Runs fn on a connection scoped to the current work: the organization of the
 * request (see tenant.ts), the system path inside asSystem, or no organization
 * at all (tenant tables are then empty and refuse writes).
 */
export async function withSql<T>(env: TeamEnv, fn: (sql: Sql) => Promise<T>): Promise<T> {
  if (!isTeamModeConfigured(env)) {
    throw new Error('DATABASE_URL is not configured');
  }

  const sql = await openScoped(env, currentScope());

  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 2 }).catch(() => undefined);
  }
}

/** fn in one organization, with a connection scoped to it. */
export function withOrg<T>(env: TeamEnv, orgId: string, fn: (sql: Sql) => Promise<T>): Promise<T> {
  return inOrg(orgId, () => withSql(env, fn));
}

/** fn on the audited system path (across organizations), for one of SYSTEM_REASONS. */
export function withSystem<T>(env: TeamEnv, reason: SystemReason, fn: (sql: Sql) => Promise<T>): Promise<T> {
  return asSystem(reason, () => withSql(env, fn));
}

/**
 * The table owner's connection, for schema changes only (tests empty tables with
 * it). Not for request work: nothing is scoped on it.
 */
export async function withSchemaOwner<T>(env: TeamEnv, fn: (sql: Sql) => Promise<T>): Promise<T> {
  if (!isTeamModeConfigured(env)) {
    throw new Error('DATABASE_URL is not configured');
  }

  await schemaReadyFor(env);

  const sql = connect(env, { 'devr.system': 'on', application_name: 'devr-migrations' });

  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 2 }).catch(() => undefined);
  }
}

export async function ensureSchema(sql: Sql, env: TeamEnv) {
  // A transaction-scoped advisory lock keeps two instances from racing the DDL.
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727001)`;

    await tx`
      create table if not exists team_users (
        id uuid primary key default gen_random_uuid(),
        email text not null unique,
        name text not null,
        password_hash text not null,
        role text not null default 'member',
        disabled boolean not null default false,
        created_at timestamptz not null default now(),
        last_login_at timestamptz
      )`;

    await tx`
      create table if not exists team_sessions (
        token_hash text primary key,
        user_id uuid not null references team_users(id) on delete cascade,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null
      )`;

    await tx`create index if not exists team_sessions_user_idx on team_sessions(user_id)`;

    await tx`
      create table if not exists team_invites (
        token_hash text primary key,
        email text not null,
        role text not null default 'member' check (role in ('admin', 'member')),
        created_by uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        used_at timestamptz,
        used_by uuid references team_users(id) on delete set null
      )`;

    await tx`
      create table if not exists team_projects (
        id text primary key,
        url_id text unique,
        description text,
        messages jsonb not null default '[]'::jsonb,
        timestamp text not null,
        metadata jsonb,
        owner_id uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )`;

    await tx`create index if not exists team_projects_updated_idx on team_projects(updated_at desc)`;

    await tx`
      create table if not exists team_password_resets (
        token_hash text primary key,
        user_id uuid not null references team_users(id) on delete cascade,
        created_by uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        used_at timestamptz
      )`;

    // Session details shown on the Team page ("signed in on Chrome, macOS · 2 h ago").
    await tx`alter table team_sessions add column if not exists id uuid not null default gen_random_uuid()`;
    await tx`alter table team_sessions add column if not exists ip text`;
    await tx`alter table team_sessions add column if not exists user_agent text`;
    await tx`alter table team_sessions add column if not exists last_seen_at timestamptz not null default now()`;

    // When this session's person last signed in again with Google / GitHub to confirm a handover (used once).
    await tx`alter table team_sessions add column if not exists identity_confirmed_at timestamptz`;

    // The invited person said, signed in, that this email already has an account in another team.
    await tx`alter table team_invites add column if not exists other_team_at timestamptz`;

    // Sign-in attempts drive throttling; rows older than a day are pruned on each sign-in.
    await tx`
      create table if not exists team_login_attempts (
        id bigserial primary key,
        email text not null,
        ip text not null,
        success boolean not null,
        attempted_at timestamptz not null default now()
      )`;

    await tx`create index if not exists team_login_attempts_email_idx on team_login_attempts(email, attempted_at)`;
    await tx`create index if not exists team_login_attempts_ip_idx on team_login_attempts(ip, attempted_at)`;

    // Append-only record of security-relevant actions, shown to admins on the Team page.
    await tx`
      create table if not exists team_audit (
        id bigserial primary key,
        at timestamptz not null default now(),
        actor_id uuid references team_users(id) on delete set null,
        actor_email text,
        action text not null,
        target text,
        ip text,
        detail jsonb
      )`;

    await tx`create index if not exists team_audit_at_idx on team_audit(at desc)`;

    /*
     * Published apps (served by the separate app host service, apphost/).
     * A release is an immutable set of built files; each app has a dev and a prod
     * pointer to a release, so promoting ships the exact bytes tested on dev.
     */
    await tx`
      create table if not exists studio_apps (
        id uuid primary key default gen_random_uuid(),
        project_id text not null unique,
        slug text not null unique,
        name text not null,
        created_by uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now()
      )`;

    await tx`
      create table if not exists studio_app_releases (
        id uuid primary key default gen_random_uuid(),
        app_id uuid not null references studio_apps(id) on delete cascade,
        number int not null,
        note text,
        file_count int not null,
        total_bytes bigint not null,
        created_by uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now(),
        unique (app_id, number)
      )`;

    await tx`
      create table if not exists studio_app_files (
        release_id uuid not null references studio_app_releases(id) on delete cascade,
        path text not null,
        content_type text not null,
        content bytea not null,
        primary key (release_id, path)
      )`;

    await tx`
      create table if not exists studio_app_envs (
        app_id uuid not null references studio_apps(id) on delete cascade,
        env text not null check (env in ('dev', 'prod')),
        release_id uuid not null references studio_app_releases(id),
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now(),
        primary key (app_id, env)
      )`;

    // message_id '' is the latest snapshot; other rows are archived checkpoints.
    await tx`
      create table if not exists team_project_snapshots (
        chat_id text not null,
        message_id text not null default '',
        snapshot jsonb not null,
        updated_at timestamptz not null default now(),
        primary key (chat_id, message_id)
      )`;

    /*
     * Built-in backend for published apps (served by apphost/backend.mjs).
     * studio_app_backends holds the live config from studio.backend.json (used by
     * Dev); each release keeps a copy in studio_app_releases.backend (used by Prod).
     * Users, sessions and records are separate per app and environment.
     */
    await tx`
      create table if not exists studio_app_backends (
        app_id uuid primary key references studio_apps(id) on delete cascade,
        config jsonb not null,
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;

    await tx`alter table studio_app_releases add column if not exists backend jsonb`;
    await tx`alter table studio_app_releases add column if not exists security jsonb`;

    await tx`
      create table if not exists app_users (
        id uuid primary key default gen_random_uuid(),
        app_id uuid not null references studio_apps(id) on delete cascade,
        env text not null check (env in ('dev', 'prod')),
        email text not null,
        name text not null default '',
        password_hash text not null,
        role text not null,
        disabled boolean not null default false,
        created_at timestamptz not null default now(),
        last_login_at timestamptz,
        unique (app_id, env, email)
      )`;

    await tx`
      create table if not exists app_sessions (
        token_hash text primary key,
        user_id uuid not null references app_users(id) on delete cascade,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null
      )`;

    await tx`create index if not exists app_sessions_user_idx on app_sessions(user_id)`;

    await tx`
      create table if not exists app_records (
        id uuid primary key default gen_random_uuid(),
        app_id uuid not null references studio_apps(id) on delete cascade,
        env text not null check (env in ('dev', 'prod')),
        collection text not null,
        owner_id uuid references app_users(id) on delete set null,
        data jsonb not null,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )`;

    await tx`
      create index if not exists app_records_list_idx on app_records(app_id, env, collection, created_at desc)`;

    // Sign in with Devr: one-time grants the app host redeems (code for redirects, challenge for the preview).
    await tx`
      create table if not exists team_app_signins (
        id uuid primary key default gen_random_uuid(),
        code_hash text unique,
        challenge text unique,
        user_id uuid not null references team_users(id) on delete cascade,
        app_id uuid not null references studio_apps(id) on delete cascade,
        env text not null check (env in ('dev', 'prod')),
        expires_at timestamptz not null,
        used_at timestamptz,
        created_at timestamptz not null default now()
      )`;

    // Uploaded files of published apps (apphost/files.mjs); bytes stay in Postgres, so backups include them.
    await tx`
      create table if not exists app_files (
        id uuid primary key default gen_random_uuid(),
        app_id uuid not null references studio_apps(id) on delete cascade,
        env text not null check (env in ('dev', 'prod')),
        owner_id uuid references app_users(id) on delete set null,
        name text not null,
        type text not null,
        size integer not null,
        public boolean not null default false,
        data bytea not null,
        created_at timestamptz not null default now()
      )`;

    await tx`create index if not exists app_files_list_idx on app_files(app_id, env, created_at desc)`;

    // Backups of each app's Prod data, taken before every promote or roll back (app-backups-sql.ts).
    await ensureBackupTables(tx as unknown as Sql);

    /*
     * Collaboration: per-project access (team_access applies to every member;
     * team_project_members grants specific people more), a revision counter so a
     * stale save is rejected instead of silently overwriting a teammate, and
     * presence for "who is here / who is generating".
     */
    await tx`alter table team_projects add column if not exists revision integer not null default 0`;
    await tx`alter table team_projects add column if not exists updated_by uuid references team_users(id) on delete set null`;
    await tx`
      alter table team_projects add column if not exists team_access text not null default 'edit'
        check (team_access in ('edit', 'view', 'none'))`;

    await tx`
      create table if not exists team_project_members (
        project_id text not null references team_projects(id) on delete cascade,
        user_id uuid not null references team_users(id) on delete cascade,
        role text not null check (role in ('editor', 'viewer')),
        added_by uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now(),
        primary key (project_id, user_id)
      )`;

    await tx`
      create table if not exists team_presence (
        project_id text not null,
        user_id uuid not null references team_users(id) on delete cascade,
        generating boolean not null default false,
        seen_at timestamptz not null default now(),
        primary key (project_id, user_id)
      )`;

    // Team library: design systems and skills, summoned per project or message.
    await tx`
      create table if not exists team_library (
        id uuid primary key default gen_random_uuid(),
        kind text not null check (kind in ('design', 'skill')),
        name text not null,
        description text not null default '',
        icon text not null default '',
        instructions text not null default '',
        tags text[] not null default '{}',
        tokens jsonb,
        visibility text not null default 'team' check (visibility in ('team', 'private')),
        is_default boolean not null default false,
        seed_key text unique,
        created_by uuid references team_users(id) on delete set null,
        updated_by uuid references team_users(id) on delete set null,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        archived_at timestamptz
      )`;

    await tx`
      create table if not exists team_project_library (
        project_id text not null references team_projects(id) on delete cascade,
        item_id uuid not null references team_library(id) on delete cascade,
        primary key (project_id, item_id)
      )`;

    /*
     * Skill search for large libraries. array_to_string is only "stable", so a
     * small immutable wrapper makes the text indexable (for text[] it never varies).
     */
    await tx`
      create or replace function devr_skill_doc(n text, d text, t text[], i text) returns tsvector
      language sql immutable parallel safe as $fn$
        select to_tsvector('simple'::regconfig, coalesce(n, '') || ' ' || coalesce(d, '') || ' ' ||
          coalesce(array_to_string(t, ' '), '') || ' ' || left(coalesce(i, ''), 4000))
      $fn$`;
    await tx`
      create index if not exists team_library_skill_search on team_library
      using gin (devr_skill_doc(name, description, tags, instructions))
      where kind = 'skill' and archived_at is null`;

    // Your photo (Settings → Account): a small square image chosen by the member; null shows initials.
    await tx`alter table team_users add column if not exists photo bytea`;
    await tx`alter table team_users add column if not exists photo_type text`;
    await tx`alter table team_users add column if not exists photo_updated_at timestamptz`;

    /*
     * Invites to a published app (Apps → People). Devr stores only a hash
     * of the one-time token; the app host redeems it (apphost/invites.mjs).
     */
    await tx`
      create table if not exists app_invites (
        id uuid primary key default gen_random_uuid(),
        app_id uuid not null references studio_apps(id) on delete cascade,
        env text not null check (env in ('dev', 'prod')),
        email text not null,
        role text not null,
        app_name text not null default '',
        token_hash text not null unique,
        invited_by uuid references team_users(id) on delete set null,
        invited_by_name text not null default '',
        emailed boolean not null default false,
        send_count integer not null default 1,
        created_at timestamptz not null default now(),
        sent_at timestamptz not null default now(),
        expires_at timestamptz not null,
        accepted_at timestamptz,
        revoked_at timestamptz,
        user_id uuid references app_users(id) on delete set null
      )`;

    await tx`create index if not exists app_invites_app_idx on app_invites(app_id, env, created_at desc)`;

    /*
     * Connections to people's own tools (app/lib/team/connections.ts). Tokens
     * live only in the connection service (Nango); Devr keeps the manifest
     * of apps with their own server (devr.json) and which connections it has
     * seen, so connecting and disconnecting are in the security activity.
     */
    await tx`
      create table if not exists studio_app_manifests (
        app_id uuid primary key references studio_apps(id) on delete cascade,
        manifest jsonb not null,
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;

    await tx`
      create table if not exists app_connections (
        app_id uuid not null references studio_apps(id) on delete cascade,
        owner_key text not null,
        integration text not null,
        connection_id text not null,
        env text not null check (env in ('dev', 'prod')),
        created_at timestamptz not null default now(),
        primary key (app_id, owner_key, integration, connection_id)
      )`;

    // Custom connectors (remote MCP servers) shared by the workspace; admins manage them.
    await tx`
      create table if not exists workspace_connectors (
        id smallint primary key default 1 check (id = 1),
        config_encrypted text not null,
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;

    /*
     * Workspace keys saved from the setup pages (AI provider, Railway, GitHub,
     * Resend), encrypted with TEAM_SECRET_KEY. Environment variables override them.
     */
    await tx`
      create table if not exists workspace_settings (
        name text primary key,
        value_encrypted text not null,
        hint text not null default '',
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;

    /*
     * AI spend: one row per model call (token counts and dollars, never
     * prompt content), and the workspace's spending limits (one row; none
     * saved means the defaults). See app/lib/.server/team/ai-usage.ts.
     */
    await tx`
      create table if not exists ai_usage (
        id bigserial primary key,
        workspace text not null default 'default',
        user_id uuid references team_users(id) on delete set null,
        project text,
        model text not null,
        provider text not null,
        task text not null,
        input integer not null default 0,
        output integer not null default 0,
        cache_read integer not null default 0,
        cache_write integer not null default 0,
        usd numeric(14, 6),
        created_at timestamptz not null default now()
      )`;

    await tx`create index if not exists ai_usage_created_idx on ai_usage(created_at desc)`;
    await tx`create index if not exists ai_usage_user_idx on ai_usage(user_id, created_at desc)`;

    await tx`
      create table if not exists ai_budgets (
        id smallint primary key default 1 check (id = 1),
        per_build_usd numeric(12, 2),
        per_person_daily_usd numeric(12, 2),
        workspace_monthly_usd numeric(12, 2),
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;

    /*
     * How apps spread (app/lib/.server/team/sharing.ts): an owner can let
     * people remix an app (copy its code, never its data or secrets) and share
     * a read-only link to Dev. The gallery column is no longer read (the
     * gallery page was removed); it stays so existing data is untouched.
     * The workspace decides whether published apps show "Made with Devr".
     */
    await tx`alter table studio_apps add column if not exists remixable boolean not null default false`;
    await tx`alter table studio_apps add column if not exists gallery text not null default 'team'`;
    await tx`alter table studio_apps add column if not exists category text`;
    await tx`alter table studio_apps add column if not exists summary text`;
    await tx`alter table studio_apps add column if not exists remix_count int not null default 0`;
    await tx`alter table studio_apps add column if not exists share_token text unique`;
    await tx`alter table team_projects add column if not exists remix_of uuid references studio_apps(id) on delete set null`;

    /*
     * A member's own AI keys (app/lib/.server/team/member-keys.ts): used only for that
     * person's builds, encrypted with TEAM_SECRET_KEY, never shown again. Spend on them is
     * marked own_key and left out of the team's budgets. ai_keys_policy: may members fall
     * back to the team's keys ('team-fallback') or must they bring their own ('own-required').
     */
    await tx`
      create table if not exists member_ai_keys (
        user_id uuid not null references team_users(id) on delete cascade,
        provider text not null,
        value_encrypted text not null,
        hint text not null default '',
        updated_at timestamptz not null default now(),
        primary key (user_id, provider)
      )`;
    await tx`alter table ai_usage add column if not exists own_key boolean not null default false`;

    await tx`
      create table if not exists workspace_prefs (
        id smallint primary key default 1 check (id = 1),
        made_with_badge boolean not null default true,
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;
    await tx`alter table workspace_prefs add column if not exists ai_keys_policy text not null default 'shared-byok'`;

    /*
     * The organization's owner (2026-12): the first person to sign up owns it and is the
     * only one who decides how AI is paid for. Workspaces created before then get their
     * earliest active admin as owner. At most one owner, enforced by a unique index.
     */
    await tx`alter table team_users drop constraint if exists team_users_role_check`;
    await tx`alter table team_users add constraint team_users_role_check check (role in ('owner', 'admin', 'member'))`;
    await tx`
      update team_users set role = 'owner'
      where id = (
        select id from team_users where role = 'admin' and disabled = false order by created_at limit 1
      )
      and not exists (select 1 from team_users where role = 'owner')`;

    // At most one owner: per organization since 2026-12 (org-schema.ts replaces the old server-wide index).

    /*
     * AI key modes: 'shared' (the organization's key only), 'shared-byok' (organization key,
     * people may use their own), 'byok' (everyone brings their own). Earlier values mapped once.
     */
    await tx`alter table workspace_prefs alter column ai_keys_policy set default 'shared-byok'`;
    await tx`update workspace_prefs set ai_keys_policy = 'shared-byok' where ai_keys_policy = 'team-fallback'`;
    await tx`update workspace_prefs set ai_keys_policy = 'byok' where ai_keys_policy = 'own-required'`;

    // Per-person spending limits (null = the organization's default) and the analytics index.
    await tx`
      create table if not exists member_ai_limits (
        user_id uuid primary key references team_users(id) on delete cascade,
        daily_usd numeric(12, 2),
        monthly_usd numeric(12, 2),
        updated_by uuid references team_users(id) on delete set null,
        updated_at timestamptz not null default now()
      )`;
    await tx`alter table ai_budgets add column if not exists per_person_monthly_usd numeric(12, 2)`;
    await tx`create index if not exists ai_usage_workspace_created_idx on ai_usage(workspace, created_at desc)`;

    // Own hosting per app: project_infra, infra_operations, devr_jobs (see app/lib/.server/infra/).
    await ensureInfraSchema(tx as unknown as Sql);

    // Email: the outbox, preferences, unsubscribe signing key, reset-request limits (app/lib/.server/email/).
    await ensureEmailSchema(tx as unknown as Sql);

    /*
     * Sign-in with Google or GitHub (oauth-signin.ts): the provider account a person is linked to.
     * Matched by provider + subject (the provider's stable id), never by email alone once linked.
     */
    await tx`
      create table if not exists team_identities (
        provider text not null check (provider in ('google', 'github')),
        subject text not null,
        user_id uuid not null references team_users(id) on delete cascade,
        email text not null,
        created_at timestamptz not null default now(),
        unique (provider, subject)
      )`;
    await tx`create index if not exists team_identities_user_idx on team_identities(user_id)`;

    // Build timings, project secrets, data checkpoints and QA snapshots (once created on first use).
    await tx`
    create table if not exists team_build_timings (
      id bigserial primary key,
      first_file_ms integer,
      preview_ms integer,
      done_ms integer not null,
      first_build boolean not null default false,
      created_at timestamptz not null default now()
    )`;

    await tx`
    create table if not exists team_project_secrets (
      project_id text not null references team_projects(id) on delete cascade,
      env text not null check (env in ('dev', 'prod')),
      name text not null,
      sealed text not null,
      hint text not null,
      updated_by text,
      updated_at timestamptz not null default now(),
      primary key (project_id, env, name)
    )`;

    await tx`
    create table if not exists team_data_checkpoints (
      project_id text not null references team_projects(id) on delete cascade,
      message_id text not null,
      users jsonb not null,
      records jsonb not null,
      user_count int not null,
      record_count int not null,
      created_at timestamptz not null default now(),
      primary key (project_id, message_id)
    )`;

    await tx`
    create table if not exists team_qa_snapshots (
      project_id text primary key references team_projects(id) on delete cascade,
      app_id uuid not null,
      users jsonb not null,
      records jsonb not null,
      file_ids jsonb not null,
      invite_ids jsonb not null,
      created_at timestamptz not null default now()
    )`;

    /*
     * Devr Cloud signup (app/cloud/.server/signup.ts): one-time email verification links,
     * stored as a hash, valid 24 hours. Community never writes to it.
     */
    await tx`
      create table if not exists email_verifications (
        token_hash text primary key,
        user_id uuid not null references team_users(id) on delete cascade,
        email text not null,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        used_at timestamptz
      )`;

    // True only for people who signed up with an email address and have not opened the link yet.
    await tx`alter table team_users add column if not exists email_unverified boolean not null default false`;

    // Organizations, org_id on every tenant table and forced row-level security (org-schema.ts).
    await ensureOrganizations(tx as unknown as Sql);
    await applyTenancy(tx as unknown as Sql);
  });

  const { seedLibrary } = await import('./library');
  await seedLibrary(sql);

  await bootstrapAdmin(sql, env);
}

/*
 * The first admin comes from ADMIN_EMAIL / ADMIN_PASSWORD, and only while the
 * users table is empty. After that, people join through invites, so changing the
 * variables later never creates or resets an account.
 */
async function bootstrapAdmin(sql: Sql, env: TeamEnv) {
  const email = normalizeEmail(env.ADMIN_EMAIL);
  const password = typeof env.ADMIN_PASSWORD === 'string' ? env.ADMIN_PASSWORD : '';

  if (!email || !password) {
    return;
  }

  const [{ count }] = await sql<{ count: number }[]>`select count(*)::int as count from team_users`;

  if (count > 0) {
    return;
  }

  const { hashPassword } = await import('./password');
  const name = typeof env.ADMIN_NAME === 'string' && env.ADMIN_NAME.trim() ? env.ADMIN_NAME.trim() : 'Admin';

  await sql`
    insert into team_users (org_id, email, name, password_hash, role)
    values (${DEFAULT_ORG_ID}, ${email}, ${name}, ${await hashPassword(password)}, 'owner')
    on conflict (email) do nothing`;
  await sql`
    update organizations set owner_id = (select id from team_users where email = ${email}),
      name = ${`${name.split(' ')[0]}'s team`}
    where id = ${DEFAULT_ORG_ID} and owner_id is null`;
}

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

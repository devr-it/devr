import type { Sql } from './sql';
import { DEFAULT_ORG_ID } from './tenant';

/*
 * Organizations and row-level security (docs/organizations.md).
 *
 * Every table Devr creates is listed below, exactly once:
 *
 * - TENANT_TABLES hold one organization's data. Each has `org_id text not null`
 *   (rows that existed before organizations are backfilled with 'default'), an
 *   index on it, and a forced row-level security policy: a row is visible and
 *   writable only when its org_id equals the connection's `devr.org_id`, or on
 *   the audited system path (`devr.system = 'on'`). New rows take org_id from
 *   `devr.org_id` by default, so a write with no organization fails.
 * - GLOBAL_TABLES hold no organization's data (sign-in throttling, the email
 *   signing key, Stripe event ids, worker heartbeats). They also have forced
 *   row-level security, with a policy that only the system path passes.
 *
 * test/organizations.pg.spec.ts checks every table in the database against
 * these lists, so a new table without a decision fails the tests.
 *
 * The migration is idempotent and never drops data: columns are added with a
 * constant default (no table rewrite), constraints that meant "unique in the
 * team" become unique per organization, and policies are only created when
 * missing. It runs inside ensureSchema's transaction under its advisory lock.
 */

export interface TenantTable {
  name: string;

  /** The column holding the organization's id ('id' only for organizations itself). */
  key: 'org_id' | 'id';
  what: string;
}

export const TENANT_TABLES: readonly TenantTable[] = [
  { name: 'organizations', key: 'id', what: 'The organization itself (name, slug, owner).' },
  { name: 'org_members', key: 'org_id', what: 'Who belongs to the organization, with their role.' },
  { name: 'team_users', key: 'org_id', what: 'People (email is unique across Devr).' },
  { name: 'team_sessions', key: 'org_id', what: 'Signed-in sessions.' },
  { name: 'team_invites', key: 'org_id', what: 'Team invites (the token hash is unique across Devr).' },
  { name: 'team_password_resets', key: 'org_id', what: 'Password reset links.' },
  { name: 'team_identities', key: 'org_id', what: 'Linked Google / GitHub accounts.' },
  { name: 'team_audit', key: 'org_id', what: 'Security activity.' },
  { name: 'team_projects', key: 'org_id', what: 'Projects and their chats.' },
  { name: 'team_project_snapshots', key: 'org_id', what: 'Project files (latest and checkpoints).' },
  { name: 'team_project_members', key: 'org_id', what: 'Per-project sharing.' },
  { name: 'team_presence', key: 'org_id', what: 'Who is in a project now.' },
  { name: 'team_project_secrets', key: 'org_id', what: 'Project secrets (sealed).' },
  { name: 'team_project_library', key: 'org_id', what: 'Design systems and skills used by a project.' },
  { name: 'team_library', key: 'org_id', what: 'The library: design systems and skills.' },
  { name: 'team_build_timings', key: 'org_id', what: 'Build speed telemetry.' },
  { name: 'team_data_checkpoints', key: 'org_id', what: 'App data checkpoints per chat message.' },
  { name: 'team_qa_snapshots', key: 'org_id', what: 'App data before an automated check.' },
  { name: 'team_app_signins', key: 'org_id', what: 'Sign in with Devr grants for published apps.' },
  { name: 'studio_apps', key: 'org_id', what: 'Published apps (slug and share token unique across Devr).' },
  { name: 'studio_app_releases', key: 'org_id', what: 'App releases.' },
  { name: 'studio_app_files', key: 'org_id', what: 'Built files of each release.' },
  { name: 'studio_app_envs', key: 'org_id', what: 'Dev / Prod pointers.' },
  { name: 'studio_app_backends', key: 'org_id', what: 'Built-in backend config.' },
  { name: 'studio_app_manifests', key: 'org_id', what: 'Manifests of apps with their own server.' },
  { name: 'app_users', key: 'org_id', what: 'Accounts inside published apps.' },
  { name: 'app_sessions', key: 'org_id', what: 'Sessions inside published apps.' },
  { name: 'app_records', key: 'org_id', what: 'Built-in data of published apps.' },
  { name: 'app_files', key: 'org_id', what: 'Uploaded files of published apps.' },
  { name: 'app_invites', key: 'org_id', what: 'Invites into published apps.' },
  { name: 'app_connections', key: 'org_id', what: 'Connections an app has seen.' },
  { name: 'app_backups', key: 'org_id', what: 'Backups of app data.' },
  { name: 'app_backup_users', key: 'org_id', what: 'Backed-up app accounts.' },
  { name: 'app_backup_records', key: 'org_id', what: 'Backed-up app records.' },
  { name: 'app_backup_files', key: 'org_id', what: 'Backed-up app file listings.' },
  { name: 'workspace_settings', key: 'org_id', what: 'Saved keys (sealed).' },
  { name: 'workspace_prefs', key: 'org_id', what: 'Organization preferences (badge, AI key mode).' },
  { name: 'workspace_connectors', key: 'org_id', what: 'Custom connectors (sealed).' },
  { name: 'workspace_hosting', key: 'org_id', what: 'Where apps go by default.' },
  { name: 'project_hosting', key: 'org_id', what: 'Per-project hosting choices and exports.' },
  { name: 'project_infra', key: 'org_id', what: 'Own hosting per app.' },
  { name: 'infra_operations', key: 'org_id', what: 'Provisioning steps.' },
  { name: 'devr_jobs', key: 'org_id', what: 'Background jobs.' },
  { name: 'devr_error_log', key: 'org_id', what: 'Recent server errors (redacted).' },
  { name: 'ai_usage', key: 'org_id', what: 'AI spend per model call.' },
  { name: 'ai_budgets', key: 'org_id', what: 'Spending limits.' },
  { name: 'member_ai_keys', key: 'org_id', what: "People's own AI keys (sealed)." },
  { name: 'member_ai_limits', key: 'org_id', what: 'Per-person spending limits.' },
  { name: 'email_outbox', key: 'org_id', what: 'Queued and sent email.' },
  { name: 'email_preferences', key: 'org_id', what: 'Per-person email choices.' },
  { name: 'email_verifications', key: 'org_id', what: 'Devr Cloud signup: email verification links.' },
  { name: 'billing_accounts', key: 'org_id', what: 'Devr Cloud: plan and Stripe customer.' },
  { name: 'credit_ledger', key: 'org_id', what: 'Devr Cloud: credits (append-only).' },
  { name: 'billing_notes', key: 'org_id', what: 'Devr Cloud: operator notes on ledger rows.' },
];

export const GLOBAL_TABLES: readonly { name: string; what: string; readable?: true }[] = [
  { name: 'team_login_attempts', what: 'Failed sign-ins by email and IP (throttling across Devr).' },
  { name: 'team_reset_requests', what: '"Forgot password?" and signup requests by email and IP (rate limits).' },
  {
    name: 'email_settings',
    what: 'The key that signs unsubscribe links (read by any request, written only at startup).',
    readable: true,
  },
  {
    name: 'devr_workers',
    what: 'Background worker heartbeats (read by any request: "is the worker running").',
    readable: true,
  },
  { name: 'stripe_events', what: 'Devr Cloud: Stripe event ids already handled.' },
];

/** The role every Studio connection switches to, so row-level security applies even to a superuser login. */
export const TENANT_ROLE = 'devr_tenant';

const POLICY = 'devr_tenant_v1';

/** Global tables everyone may read (no organization's data in them); writes stay on the system path. */
const READ_POLICY = 'devr_read_v1';

/*
 * One function applies the rules to a table, so startup costs one round trip per
 * table and does nothing (no lock) when everything is already in place.
 */
const APPLY_FUNCTION = `
create or replace function devr_apply_tenancy(t text, key text, global boolean) returns void
language plpgsql as $fn$
declare
  rel regclass := to_regclass(t);
  expr text;
  def text;
  p record;
begin
  if rel is null then
    return;
  end if;

  if not global and key = 'org_id' then
    if not exists (select 1 from pg_attribute where attrelid = rel and attname = 'org_id' and not attisdropped) then
      execute format('alter table %I add column org_id text not null default %L', t, 'default');
    end if;

    select pg_get_expr(d.adbin, d.adrelid) into def
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
    where d.adrelid = rel and a.attname = 'org_id';

    if coalesce(def, '') not like '%devr.org_id%' then
      execute format('alter table %I alter column org_id set default nullif(current_setting(%L, true), %L)',
        t, 'devr.org_id', '');
    end if;

    if exists (select 1 from pg_attribute where attrelid = rel and attname = 'org_id' and not attnotnull) then
      execute format('update %I set org_id = %L where org_id is null', t, 'default');
      execute format('alter table %I alter column org_id set not null', t);
    end if;

    if not exists (
      select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
      where i.indrelid = rel and a.attname = 'org_id'
    ) then
      execute format('create index if not exists %I on %I (org_id)', t || '_org_idx', t);
    end if;
  end if;

  if global then
    expr := '(current_setting(''devr.system'', true) = ''on'')';
  else
    expr := format('((%I = current_setting(''devr.org_id'', true)) or (current_setting(''devr.system'', true) = ''on''))', key);
  end if;

  if not exists (select 1 from pg_class where oid = rel and relrowsecurity and relforcerowsecurity) then
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
  end if;

  for p in select policyname from pg_policies where schemaname = current_schema() and tablename = t loop
    if p.policyname not in ('${POLICY}', '${READ_POLICY}') then
      execute format('drop policy %I on %I', p.policyname, t);
    end if;
  end loop;

  if not exists (select 1 from pg_policies where schemaname = current_schema() and tablename = t and policyname = '${POLICY}') then
    execute format('create policy ${POLICY} on %I using %s with check %s', t, expr, expr);
  end if;
end
$fn$`;

/** Organizations, memberships and per-organization constraints. Runs before applyTenancy. */
export async function ensureOrganizations(tx: Sql): Promise<void> {
  await tx.unsafe(APPLY_FUNCTION);

  await tx`
    create table if not exists organizations (
      id text primary key default gen_random_uuid()::text,
      slug text not null unique,
      name text not null,
      owner_id uuid references team_users(id) on delete set null,
      created_at timestamptz not null default now()
    )`;

  // Everything that existed before organizations belongs to this one; billing rows already use its id.
  await tx`
    insert into organizations (id, slug, name, owner_id)
    select ${DEFAULT_ORG_ID}, ${DEFAULT_ORG_ID},
      coalesce((select split_part(name, ' ', 1) || '''s team' from team_users where role = 'owner' limit 1), 'My team'),
      (select id from team_users where role = 'owner' limit 1)
    on conflict (id) do nothing`;

  await tx`
    create table if not exists org_members (
      org_id text not null references organizations(id) on delete cascade,
      user_id uuid not null references team_users(id) on delete cascade,
      role text not null check (role in ('owner', 'admin', 'member')),
      created_at timestamptz not null default now(),
      primary key (org_id, user_id)
    )`;

  // One organization per person for now; dropping this index is all that allows more.
  await tx`create unique index if not exists org_members_one_org on org_members(user_id)`;

  // team_users carries the person's organization and role; org_members follows it through a trigger.
  await tx`select devr_apply_tenancy('team_users', 'org_id', false)`;
  await tx`
    create or replace function devr_sync_org_member() returns trigger language plpgsql as $fn$
    begin
      insert into org_members (org_id, user_id, role) values (new.org_id, new.id, new.role)
      on conflict (user_id) do update set org_id = excluded.org_id, role = excluded.role;
      if tg_op = 'UPDATE' and new.role = 'owner' and old.role is distinct from 'owner' then
        update organizations set owner_id = new.id where id = new.org_id;
      end if;
      return new;
    end
    $fn$`;
  await tx`drop trigger if exists devr_sync_org_member on team_users`;
  await tx`
    create trigger devr_sync_org_member after insert or update of org_id, role on team_users
    for each row execute function devr_sync_org_member()`;
  await tx`
    insert into org_members (org_id, user_id, role)
    select org_id, id, role from team_users
    on conflict (user_id) do nothing`;

  // At most one owner per organization (was: per server).
  await tx`drop index if exists team_users_one_owner`;
  await tx`create unique index if not exists team_users_one_owner_per_org on team_users (org_id) where role = 'owner'`;
}

/** Makes uniqueness that meant "in this team" mean "in this organization". Needs org_id everywhere. */
async function perOrganizationConstraints(tx: Sql): Promise<void> {
  await tx`alter table team_projects drop constraint if exists team_projects_url_id_key`;
  await tx`create unique index if not exists team_projects_org_url_id on team_projects (org_id, url_id)`;

  await tx`alter table team_library drop constraint if exists team_library_seed_key_key`;
  await tx`create unique index if not exists team_library_org_seed_key on team_library (org_id, seed_key)`;

  await tx`alter table email_outbox drop constraint if exists email_outbox_dedupe_key_key`;
  await tx`create unique index if not exists email_outbox_org_dedupe on email_outbox (org_id, dedupe_key)`;

  // A project's files are keyed by its id within the organization, so a row in another organization never collides.
  const [{ snapshotsDone }] = await tx<{ snapshotsDone: boolean }[]>`
    select exists (
      select 1 from pg_constraint
      where conrelid = 'team_project_snapshots'::regclass and contype = 'p' and pg_get_constraintdef(oid) like '%org_id%'
    ) as "snapshotsDone"`;

  if (!snapshotsDone) {
    await tx`alter table team_project_snapshots drop constraint if exists team_project_snapshots_pkey`;
    await tx`alter table team_project_snapshots add primary key (org_id, chat_id, message_id)`;
  }

  // One-row-per-team tables become one row per organization.
  for (const [table, column] of [
    ['workspace_settings', 'name'],
    ['workspace_prefs', 'id'],
    ['workspace_connectors', 'id'],
    ['workspace_hosting', 'id'],
    ['ai_budgets', 'id'],
  ] as const) {
    const [{ done }] = await tx<{ done: boolean }[]>`
      select exists (
        select 1 from pg_constraint
        where conrelid = ${table}::regclass and contype = 'p' and pg_get_constraintdef(oid) like '%org_id%'
      ) as done`;

    if (!done) {
      await tx.unsafe(`alter table ${table} drop constraint if exists ${table}_pkey`);
      await tx.unsafe(`alter table ${table} add primary key (org_id, ${column})`);
    }
  }
}

/**
 * Adds org_id, indexes and forced row-level security to every listed table that
 * exists, creates the Studio's database role and grants it the tables.
 * Tables created later (Devr Cloud's billing tables) call it again for themselves.
 */
export async function applyTenancy(tx: Sql, only?: readonly string[]): Promise<void> {
  await tx.unsafe(APPLY_FUNCTION);

  const wanted = (name: string) => !only || only.includes(name);

  for (const table of TENANT_TABLES) {
    if (wanted(table.name)) {
      await tx`select devr_apply_tenancy(${table.name}, ${table.key}, false)`;
    }
  }

  for (const table of GLOBAL_TABLES) {
    if (wanted(table.name)) {
      await tx`select devr_apply_tenancy(${table.name}, 'org_id', true)`;

      if (table.readable) {
        const [policy] = await tx`
          select 1 from pg_policies
          where schemaname = current_schema() and tablename = ${table.name} and policyname = ${READ_POLICY}`;

        if (!policy && (await tx`select to_regclass(${table.name}) as t`)[0].t) {
          await tx.unsafe(`create policy ${READ_POLICY} on ${table.name} for select using (true)`);
        }
      }
    }
  }

  if (!only) {
    await perOrganizationConstraints(tx);
  }

  await grantTenantRole(tx);
}

/*
 * The role is created once per database cluster. Creating it needs CREATEROLE (a
 * superuser has it); without it, the login role itself must not bypass
 * row-level security, which tenantRoleStatus reports.
 */
async function grantTenantRole(tx: Sql): Promise<void> {
  await tx.unsafe(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = '${TENANT_ROLE}') then
        begin
          create role ${TENANT_ROLE} nologin;
        exception when others then
          raise notice 'devr: could not create role ${TENANT_ROLE}: %', sqlerrm;
        end;
      end if;

      if exists (select 1 from pg_roles where rolname = '${TENANT_ROLE}') then
        begin
          if not pg_has_role(current_user, '${TENANT_ROLE}', 'MEMBER') then
            execute format('grant ${TENANT_ROLE} to %I', current_user);
          end if;
        exception when others then
          raise notice 'devr: could not join role ${TENANT_ROLE}: %', sqlerrm;
        end;

        begin
          execute format('grant usage on schema %I to ${TENANT_ROLE}', current_schema());
          execute format('grant select, insert, update, delete on all tables in schema %I to ${TENANT_ROLE}', current_schema());
          execute format('grant usage, select, update on all sequences in schema %I to ${TENANT_ROLE}', current_schema());
        exception when others then
          raise notice 'devr: could not grant ${TENANT_ROLE}: %', sqlerrm;
        end;
      end if;
    end
    $$`);
}

export interface TenantRoleStatus {
  /** The role to switch to, or null when the login role is used as it is. */
  role: string | null;

  /** Row-level security applies to the connection (false: superuser or BYPASSRLS without the role). */
  enforced: boolean;
}

/** Whether connections can switch to the tenant role, and whether RLS then applies. */
export async function tenantRoleStatus(sql: Sql): Promise<TenantRoleStatus> {
  const [row] = await sql<{ usable: boolean; bypass: boolean }[]>`
    select
      exists (select 1 from pg_roles where rolname = ${TENANT_ROLE})
        and pg_has_role(current_user, ${TENANT_ROLE}, 'MEMBER')
        and has_table_privilege(${TENANT_ROLE}, 'team_users', 'select') as usable,
      (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) as bypass`;

  if (row?.usable) {
    return { role: TENANT_ROLE, enforced: true };
  }

  return { role: null, enforced: !row?.bypass };
}

import type { Sql } from './sql.ts';

/*
 * Backups of a published app's Prod data on the built-in backend: its users,
 * records and the details of its files (name, type, owner, sharing; the file
 * bytes stay where they are). One is taken before every change to what Prod
 * runs (promote, roll back) and before every restore, so a restore can itself
 * be undone. Rows are copied with INSERT ... SELECT, so a large app never
 * passes through the Studio's memory.
 *
 * No runtime imports: the app host's tests load this file directly against a
 * real database (apphost/backups.pg.test.mjs), with Node's type stripping.
 */

export const KEEP_BACKUPS = 20;

export type BackupReason = 'publish' | 'rollback' | 'before-restore';

export interface BackupSummary {
  id: string;
  reason: BackupReason;
  releaseNumber: number | null;
  createdBy: string | null;
  createdAt: string;
  users: number;
  records: number;
  files: number;
  bytes: number;
}

export interface RestoreResult {
  users: number;
  records: number;
  files: number;

  /** Files listed in the backup that were deleted since: their contents can't come back. */
  missingFiles: number;

  /** The backup of the data as it was just before this restore. */
  safetyBackup: BackupSummary | null;
}

export async function ensureBackupTables(sql: Sql): Promise<void> {
  await sql`
    create table if not exists app_backups (
      id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade,
      env text not null default 'prod' check (env in ('dev', 'prod')),
      reason text not null,
      release_number int,
      created_by uuid references team_users(id) on delete set null,
      created_by_name text not null default '',
      created_at timestamptz not null default now(),
      user_count int not null default 0,
      record_count int not null default 0,
      file_count int not null default 0,
      bytes bigint not null default 0
    )`;
  await sql`create index if not exists app_backups_app_idx on app_backups(app_id, env, created_at desc)`;

  await sql`
    create table if not exists app_backup_users (
      backup_id uuid not null references app_backups(id) on delete cascade,
      id uuid not null,
      email text not null,
      name text not null,
      password_hash text not null,
      role text not null,
      disabled boolean not null,
      created_at timestamptz not null,
      last_login_at timestamptz,
      primary key (backup_id, id)
    )`;

  await sql`
    create table if not exists app_backup_records (
      backup_id uuid not null references app_backups(id) on delete cascade,
      id uuid not null,
      collection text not null,
      owner_id uuid,
      data jsonb not null,
      created_at timestamptz not null,
      updated_at timestamptz not null,
      primary key (backup_id, id)
    )`;

  await sql`
    create table if not exists app_backup_files (
      backup_id uuid not null references app_backups(id) on delete cascade,
      id uuid not null,
      owner_id uuid,
      name text not null,
      type text not null,
      size integer not null,
      public boolean not null,
      created_at timestamptz not null,
      primary key (backup_id, id)
    )`;
}

interface BackupRow {
  id: string;
  reason: BackupReason;
  release_number: number | null;
  created_by_name: string;
  created_at: string | Date;
  user_count: number;
  record_count: number;
  file_count: number;
  bytes: string | number;
}

function toSummary(row: BackupRow): BackupSummary {
  return {
    id: row.id,
    reason: row.reason,
    releaseNumber: row.release_number,
    createdBy: row.created_by_name || null,
    createdAt: new Date(row.created_at).toISOString(),
    users: row.user_count,
    records: row.record_count,
    files: row.file_count,
    bytes: Number(row.bytes),
  };
}

/** One backup or restore at a time per app (inside a transaction). */
async function lockApp(tx: Sql, appId: string) {
  await tx`select pg_advisory_xact_lock(727003, hashtext(${appId}))`;
}

export interface BackupInput {
  appId: string;
  reason: BackupReason;
  releaseNumber?: number | null;
  userId?: string | null;
  userName?: string | null;

  /** Keep a backup even when Prod has no data (a restore's safety copy always counts). */
  keepEmpty?: boolean;

  /** Never pruned by this backup (the one being restored from). */
  protect?: string;
}

/** Copies Prod's users, records and file details into a new backup, inside the caller's transaction. */
async function snapshotIn(tx: Sql, input: BackupInput): Promise<BackupSummary | null> {
  const { appId } = input;

  const [counts] = await tx<{ users: number; records: number; files: number }[]>`
    select
      (select count(*)::int from app_users where app_id = ${appId} and env = 'prod') as users,
      (select count(*)::int from app_records where app_id = ${appId} and env = 'prod') as records,
      (select count(*)::int from app_files where app_id = ${appId} and env = 'prod') as files`;

  if (!input.keepEmpty && counts.users + counts.records + counts.files === 0) {
    return null;
  }

  const [backup] = await tx<{ id: string }[]>`
    insert into app_backups (app_id, env, reason, release_number, created_by, created_by_name)
    values (${appId}, 'prod', ${input.reason}, ${input.releaseNumber ?? null}, ${input.userId ?? null},
      ${(input.userName ?? '').slice(0, 120)})
    returning id`;

  await tx`
    insert into app_backup_users (backup_id, id, email, name, password_hash, role, disabled, created_at, last_login_at)
    select ${backup.id}, id, email, name, password_hash, role, disabled, created_at, last_login_at
    from app_users where app_id = ${appId} and env = 'prod'`;

  await tx`
    insert into app_backup_records (backup_id, id, collection, owner_id, data, created_at, updated_at)
    select ${backup.id}, id, collection, owner_id, data, created_at, updated_at
    from app_records where app_id = ${appId} and env = 'prod'`;

  await tx`
    insert into app_backup_files (backup_id, id, owner_id, name, type, size, public, created_at)
    select ${backup.id}, id, owner_id, name, type, size, public, created_at
    from app_files where app_id = ${appId} and env = 'prod'`;

  const [row] = await tx<BackupRow[]>`
    update app_backups set
      user_count = (select count(*)::int from app_backup_users where backup_id = ${backup.id}),
      record_count = (select count(*)::int from app_backup_records where backup_id = ${backup.id}),
      file_count = (select count(*)::int from app_backup_files where backup_id = ${backup.id}),
      bytes =
        (select coalesce(sum(pg_column_size(u.*)), 0) from app_backup_users u where u.backup_id = ${backup.id}) +
        (select coalesce(sum(pg_column_size(r.*)), 0) from app_backup_records r where r.backup_id = ${backup.id}) +
        (select coalesce(sum(pg_column_size(f.*)), 0) from app_backup_files f where f.backup_id = ${backup.id})
    where id = ${backup.id}
    returning id, reason, release_number, created_by_name, created_at, user_count, record_count, file_count, bytes`;

  // Rows go with their backup (on delete cascade).
  await tx`
    delete from app_backups where app_id = ${appId} and env = 'prod'
      and id <> coalesce(${input.protect ?? null}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
      and id not in (
      select id from app_backups where app_id = ${appId} and env = 'prod'
      order by created_at desc, id limit ${KEEP_BACKUPS})`;

  return toSummary(row);
}

/** A backup of Prod's data now. Null when Prod has nothing to keep yet. */
export async function snapshotProd(sql: Sql, input: BackupInput): Promise<BackupSummary | null> {
  return sql.begin(async (tx) => {
    await lockApp(tx as unknown as Sql, input.appId);
    return snapshotIn(tx as unknown as Sql, input);
  }) as Promise<BackupSummary | null>;
}

export async function listBackups(sql: Sql, appId: string): Promise<BackupSummary[]> {
  const rows = await sql<BackupRow[]>`
    select id, reason, release_number, created_by_name, created_at, user_count, record_count, file_count, bytes
    from app_backups where app_id = ${appId} and env = 'prod'
    order by created_at desc, id limit ${KEEP_BACKUPS}`;

  return rows.map(toSummary);
}

export class BackupNotFoundError extends Error {}

/**
 * Puts Prod's users, records and file details back as they were in the
 * backup, after keeping a copy of the data as it is now. People in the backup
 * stay signed in; people added since are removed (with their sessions);
 * records go back exactly. Files uploaded since stay; files deleted since
 * can't come back (their contents were not in the backup) and are counted.
 */
export async function restoreBackup(
  sql: Sql,
  input: { appId: string; backupId: string; userId?: string | null; userName?: string | null },
): Promise<RestoreResult> {
  const { appId, backupId } = input;

  return sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    await lockApp(tx, appId);

    const [backup] = await tx<BackupRow[]>`
      select id, reason, release_number, created_by_name, created_at, user_count, record_count, file_count, bytes
      from app_backups where id = ${backupId} and app_id = ${appId} and env = 'prod'`;

    if (!backup) {
      throw new BackupNotFoundError('That backup no longer exists.');
    }

    const safetyBackup = await snapshotIn(tx, {
      appId,
      reason: 'before-restore',
      userId: input.userId,
      userName: input.userName,
      keepEmpty: true,
      protect: backupId,
    });

    await tx`delete from app_records where app_id = ${appId} and env = 'prod'`;

    // People added since the backup go; their sessions go with them (on delete cascade).
    await tx`
      delete from app_users u where u.app_id = ${appId} and u.env = 'prod'
        and not exists (select 1 from app_backup_users b where b.backup_id = ${backupId} and b.id = u.id)`;

    // Emails are unique per app: park the remaining ones so swapped emails can't collide mid-restore.
    await tx`
      update app_users set email = 'restoring+' || id::text || '@invalid'
      where app_id = ${appId} and env = 'prod'`;

    await tx`
      insert into app_users (id, app_id, env, email, name, password_hash, role, disabled, created_at, last_login_at)
      select id, ${appId}, 'prod', email, name, password_hash, role, disabled, created_at, last_login_at
      from app_backup_users where backup_id = ${backupId}
      on conflict (id) do update set email = excluded.email, name = excluded.name,
        password_hash = excluded.password_hash, role = excluded.role, disabled = excluded.disabled,
        created_at = excluded.created_at, last_login_at = excluded.last_login_at
      where app_users.app_id = ${appId} and app_users.env = 'prod'`;

    await tx`
      insert into app_records (id, app_id, env, collection, owner_id, data, created_at, updated_at)
      select r.id, ${appId}, 'prod', r.collection,
        case when exists (select 1 from app_users u where u.id = r.owner_id) then r.owner_id end,
        r.data, r.created_at, r.updated_at
      from app_backup_records r where r.backup_id = ${backupId}`;

    const files = await tx`
      update app_files f set name = b.name, type = b.type, public = b.public,
        owner_id = case when exists (select 1 from app_users u where u.id = b.owner_id) then b.owner_id end
      from app_backup_files b
      where b.backup_id = ${backupId} and f.id = b.id and f.app_id = ${appId} and f.env = 'prod'
      returning f.id`;

    const [counts] = await tx<{ users: number; records: number }[]>`
      select
        (select count(*)::int from app_users where app_id = ${appId} and env = 'prod') as users,
        (select count(*)::int from app_records where app_id = ${appId} and env = 'prod') as records`;

    return {
      users: counts.users,
      records: counts.records,
      files: files.length,
      missingFiles: backup.file_count - files.length,
      safetyBackup,
    };
  }) as Promise<RestoreResult>;
}

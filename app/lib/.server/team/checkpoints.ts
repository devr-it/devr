import type { TeamUser } from './auth';
import { audit, type RequestMeta } from './security';
import type { Sql } from './sql';
import { getProjectAccess } from './store';

/*
 * Data checkpoints: with each build checkpoint (the file snapshot the chat
 * already keeps per message), Devr also keeps a copy of the app's Dev data,
 * meaning the built-in backend's users and records. Rolling back can then
 * restore code and test data together. Prod data is never touched.
 */

export class CheckpointError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const MAX_USERS = 2000;
export const MAX_RECORDS = 20000;

const KEEP = 50;

export interface DataCheckpoint {
  messageId: string;
  users: number;
  records: number;
  createdAt: string;
}

interface DumpUser {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  disabled: boolean;
  created_at: string;
  last_login_at: string | null;
}

interface DumpRecord {
  id: string;
  collection: string;
  owner_id: string | null;
  data: unknown;
  created_at: string;
  updated_at: string;
}

let ready: Promise<void> | undefined;

function ensureTable(sql: Sql) {
  ready ??= sql`
    create table if not exists team_data_checkpoints (
      project_id text not null references team_projects(id) on delete cascade,
      message_id text not null,
      users jsonb not null,
      records jsonb not null,
      user_count int not null,
      record_count int not null,
      created_at timestamptz not null default now(),
      primary key (project_id, message_id)
    )`.then(
    () => undefined,
    (error) => {
      ready = undefined;
      throw error;
    },
  );

  return ready;
}

function messageId(value: unknown) {
  if (typeof value !== 'string' || !/^[\w-]{1,120}$/.test(value)) {
    throw new CheckpointError('Unknown checkpoint.');
  }

  return value;
}

async function resolve(sql: Sql, user: TeamUser, key: unknown, needed: 'view' | 'edit') {
  if (typeof key !== 'string' || !key || key.length > 200) {
    throw new CheckpointError('Unknown project.', 404);
  }

  const [project] = await sql<{ id: string; app_id: string | null }[]>`
    select p.id, a.id as app_id
    from team_projects p left join studio_apps a on a.project_id = p.id
    where p.id = ${key} or p.url_id = ${key}
    order by (p.id = ${key}) desc limit 1`;

  if (!project) {
    throw new CheckpointError('Unknown project.', 404);
  }

  const access = await getProjectAccess(sql, user, project.id);
  const allowed = needed === 'view' ? access !== 'none' : access === 'owner' || access === 'edit';

  if (!allowed) {
    throw new CheckpointError('You do not have access to this project.', 403);
  }

  return project;
}

export async function listDataCheckpoints(sql: Sql, user: TeamUser, key: unknown): Promise<DataCheckpoint[]> {
  await ensureTable(sql);

  const project = await resolve(sql, user, key, 'view');

  const rows = await sql<{ message_id: string; user_count: number; record_count: number; created_at: string }[]>`
    select message_id, user_count, record_count, created_at from team_data_checkpoints
    where project_id = ${project.id} order by created_at desc`;

  return rows.map((row) => ({
    messageId: row.message_id,
    users: row.user_count,
    records: row.record_count,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

/** Copies the app's Dev users and records under this message. No app yet: nothing to keep. */
export async function saveDataCheckpoint(sql: Sql, user: TeamUser, key: unknown, rawMessageId: unknown) {
  await ensureTable(sql);

  const id = messageId(rawMessageId);
  const project = await resolve(sql, user, key, 'edit');

  if (!project.app_id) {
    return { saved: false as const, reason: 'no-app' };
  }

  const [counts] = await sql<{ users: number; records: number }[]>`
    select
      (select count(*)::int from app_users where app_id = ${project.app_id} and env = 'dev') as users,
      (select count(*)::int from app_records where app_id = ${project.app_id} and env = 'dev') as records`;

  if (counts.users > MAX_USERS || counts.records > MAX_RECORDS) {
    return { saved: false as const, reason: 'too-large' };
  }

  await sql.begin(async (tx) => {
    const users = await tx<DumpUser[]>`
      select id, email, name, password_hash, role, disabled, created_at, last_login_at
      from app_users where app_id = ${project.app_id} and env = 'dev'`;
    const records = await tx<DumpRecord[]>`
      select id, collection, owner_id, data, created_at, updated_at
      from app_records where app_id = ${project.app_id} and env = 'dev'`;

    await tx`
      insert into team_data_checkpoints (project_id, message_id, users, records, user_count, record_count)
      values (${project.id}, ${id}, ${tx.json(users as never)}, ${tx.json(records as never)}, ${users.length}, ${records.length})
      on conflict (project_id, message_id) do update set
        users = excluded.users, records = excluded.records,
        user_count = excluded.user_count, record_count = excluded.record_count, created_at = now()`;

    await tx`
      delete from team_data_checkpoints where project_id = ${project.id} and message_id in (
        select message_id from team_data_checkpoints where project_id = ${project.id}
        order by created_at desc offset ${KEEP})`;
  });

  return { saved: true as const };
}

/** Replaces the app's Dev users and records with the copy kept at this checkpoint. */
export async function restoreDataCheckpoint(
  sql: Sql,
  user: TeamUser,
  key: unknown,
  rawMessageId: unknown,
  meta?: RequestMeta,
) {
  await ensureTable(sql);

  const id = messageId(rawMessageId);
  const project = await resolve(sql, user, key, 'edit');

  if (!project.app_id) {
    throw new CheckpointError('This project has no app data yet.', 404);
  }

  const [checkpoint] = await sql<{ users: DumpUser[]; records: DumpRecord[] }[]>`
    select users, records from team_data_checkpoints where project_id = ${project.id} and message_id = ${id}`;

  if (!checkpoint) {
    throw new CheckpointError('No test data was kept for this checkpoint.', 404);
  }

  const appId = project.app_id;

  await sql.begin(async (tx) => {
    // Sessions go with their users (on delete cascade): everyone signs in again on Dev.
    await tx`delete from app_records where app_id = ${appId} and env = 'dev'`;
    await tx`delete from app_users where app_id = ${appId} and env = 'dev'`;

    for (const row of checkpoint.users) {
      await tx`
        insert into app_users (id, app_id, env, email, name, password_hash, role, disabled, created_at, last_login_at)
        values (${row.id}, ${appId}, 'dev', ${row.email}, ${row.name}, ${row.password_hash}, ${row.role},
          ${row.disabled}, ${row.created_at}, ${row.last_login_at})`;
    }

    for (const row of checkpoint.records) {
      await tx`
        insert into app_records (id, app_id, env, collection, owner_id, data, created_at, updated_at)
        values (${row.id}, ${appId}, 'dev', ${row.collection}, ${row.owner_id}, ${tx.json(row.data as never)},
          ${row.created_at}, ${row.updated_at})`;
    }
  });

  await audit(sql, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'app.backend',
    target: `project ${project.id}: Dev data restored from a checkpoint`,
    ip: meta?.ip,
    detail: { checkpoint: id, users: checkpoint.users.length, records: checkpoint.records.length },
  });

  return { users: checkpoint.users.length, records: checkpoint.records.length };
}

/*
 * QA snapshots: Devr's tester signs up and adds things on Dev while it
 * checks the app. Before a run Studio keeps a copy of the Dev users and
 * records (and the ids of files and invites); afterwards everything the run
 * added goes and everything it changed is put back. People's own sessions
 * stay valid: only rows that differ are touched.
 */

let qaReady: Promise<void> | undefined;

function ensureQaTable(sql: Sql) {
  qaReady ??= sql`
    create table if not exists team_qa_snapshots (
      project_id text primary key references team_projects(id) on delete cascade,
      app_id uuid not null,
      users jsonb not null,
      records jsonb not null,
      file_ids jsonb not null,
      invite_ids jsonb not null,
      created_at timestamptz not null default now()
    )`.then(
    () => undefined,
    (error) => {
      qaReady = undefined;
      throw error;
    },
  );

  return qaReady;
}

interface QaSnapshot {
  users: DumpUser[];
  records: DumpRecord[];
  file_ids: string[];
  invite_ids: string[];
}

interface QaCurrent {
  users: DumpUser[];
  records: { id: string; updated_at: string }[];
  file_ids: string[];
  invite_ids: string[];
}

const userKey = (user: DumpUser) =>
  JSON.stringify([
    user.email,
    user.name,
    user.password_hash,
    user.role,
    user.disabled,
    new Date(user.created_at).getTime(),
    user.last_login_at ? new Date(user.last_login_at).getTime() : null,
  ]);

/** What putting a snapshot back changes: rows the run added go, rows it changed or removed come back. */
export function planQaRestore(snapshot: QaSnapshot, current: QaCurrent) {
  const keptUsers = new Map(snapshot.users.map((user) => [user.id, user]));
  const keptRecords = new Map(snapshot.records.map((record) => [record.id, record]));
  const nowUsers = new Map(current.users.map((user) => [user.id, user]));
  const nowRecords = new Map(current.records.map((record) => [record.id, record.updated_at]));
  const keptFiles = new Set(snapshot.file_ids);
  const keptInvites = new Set(snapshot.invite_ids);

  return {
    deleteUsers: current.users.filter((user) => !keptUsers.has(user.id)).map((user) => user.id),
    putUsers: snapshot.users.filter((user) => {
      const now = nowUsers.get(user.id);
      return !now || userKey(now) !== userKey(user);
    }),
    deleteRecords: current.records.filter((record) => !keptRecords.has(record.id)).map((record) => record.id),
    putRecords: snapshot.records.filter((record) => {
      const updated = nowRecords.get(record.id);
      return updated === undefined || new Date(updated).getTime() !== new Date(record.updated_at).getTime();
    }),
    deleteFiles: current.file_ids.filter((id) => !keptFiles.has(id)),
    deleteInvites: current.invite_ids.filter((id) => !keptInvites.has(id)),
  };
}

async function readQaState(tx: Sql, appId: string) {
  const users = await tx<DumpUser[]>`
    select id, email, name, password_hash, role, disabled, created_at, last_login_at
    from app_users where app_id = ${appId} and env = 'dev'`;

  const files = await tx<{ id: string }[]>`select id from app_files where app_id = ${appId} and env = 'dev'`;
  const invites = await tx<{ id: string }[]>`select id from app_invites where app_id = ${appId} and env = 'dev'`;

  return { users, file_ids: files.map((row) => row.id), invite_ids: invites.map((row) => row.id) };
}

async function putQaSnapshotBack(tx: Sql, appId: string, snapshot: QaSnapshot) {
  const state = await readQaState(tx, appId);

  const records = await tx<{ id: string; updated_at: string }[]>`
    select id, updated_at from app_records where app_id = ${appId} and env = 'dev'`;

  const plan = planQaRestore(snapshot, { ...state, records: [...records] });

  // Rows the run added. Their sessions go with them (on delete cascade).
  if (plan.deleteRecords.length > 0) {
    await tx`delete from app_records where app_id = ${appId} and env = 'dev' and id in ${tx(plan.deleteRecords)}`;
  }

  if (plan.deleteFiles.length > 0) {
    await tx`delete from app_files where app_id = ${appId} and env = 'dev' and id in ${tx(plan.deleteFiles)}`;
  }

  if (plan.deleteInvites.length > 0) {
    await tx`delete from app_invites where app_id = ${appId} and env = 'dev' and id in ${tx(plan.deleteInvites)}`;
  }

  if (plan.deleteUsers.length > 0) {
    await tx`delete from app_users where app_id = ${appId} and env = 'dev' and id in ${tx(plan.deleteUsers)}`;
  }

  // Rows the run changed or removed, as they were.
  for (const row of plan.putUsers) {
    await tx`
      insert into app_users (id, app_id, env, email, name, password_hash, role, disabled, created_at, last_login_at)
      values (${row.id}, ${appId}, 'dev', ${row.email}, ${row.name}, ${row.password_hash}, ${row.role},
        ${row.disabled}, ${row.created_at}, ${row.last_login_at})
      on conflict (id) do update set email = excluded.email, name = excluded.name,
        password_hash = excluded.password_hash, role = excluded.role, disabled = excluded.disabled,
        created_at = excluded.created_at, last_login_at = excluded.last_login_at`;
  }

  for (const row of plan.putRecords) {
    await tx`
      insert into app_records (id, app_id, env, collection, owner_id, data, created_at, updated_at)
      values (${row.id}, ${appId}, 'dev', ${row.collection}, ${row.owner_id}, ${tx.json(row.data as never)},
        ${row.created_at}, ${row.updated_at})
      on conflict (id) do update set collection = excluded.collection, owner_id = excluded.owner_id,
        data = excluded.data, created_at = excluded.created_at, updated_at = excluded.updated_at`;
  }

  return plan;
}

/** Keeps a copy of the app's Dev data before a QA run. A copy left by a run that never finished is put back first. */
export async function saveQaSnapshot(sql: Sql, user: TeamUser, key: unknown) {
  await ensureQaTable(sql);

  const project = await resolve(sql, user, key, 'edit');

  if (!project.app_id) {
    return { saved: false as const, reason: 'no-app' };
  }

  const appId = project.app_id;

  const [counts] = await sql<{ users: number; records: number }[]>`
    select
      (select count(*)::int from app_users where app_id = ${appId} and env = 'dev') as users,
      (select count(*)::int from app_records where app_id = ${appId} and env = 'dev') as records`;

  if (counts.users > MAX_USERS || counts.records > MAX_RECORDS) {
    return { saved: false as const, reason: 'too-large' };
  }

  await sql.begin(async (tx) => {
    const [stale] = await tx<(QaSnapshot & { app_id: string })[]>`
      select app_id, users, records, file_ids, invite_ids from team_qa_snapshots
      where project_id = ${project.id} for update`;

    if (stale && stale.app_id === appId) {
      await putQaSnapshotBack(tx as unknown as Sql, appId, stale);
    }

    const state = await readQaState(tx as unknown as Sql, appId);

    const records = await tx<DumpRecord[]>`
      select id, collection, owner_id, data, created_at, updated_at
      from app_records where app_id = ${appId} and env = 'dev'`;

    await tx`
      insert into team_qa_snapshots (project_id, app_id, users, records, file_ids, invite_ids)
      values (${project.id}, ${appId}, ${tx.json(state.users as never)}, ${tx.json(records as never)},
        ${tx.json(state.file_ids as never)}, ${tx.json(state.invite_ids as never)})
      on conflict (project_id) do update set app_id = excluded.app_id, users = excluded.users,
        records = excluded.records, file_ids = excluded.file_ids, invite_ids = excluded.invite_ids, created_at = now()`;
  });

  return { saved: true as const };
}

/** Puts the copy taken before the QA run back and forgets it. */
export async function restoreQaSnapshot(sql: Sql, user: TeamUser, key: unknown) {
  await ensureQaTable(sql);

  const project = await resolve(sql, user, key, 'edit');

  return sql.begin(async (tx) => {
    const [snapshot] = await tx<(QaSnapshot & { app_id: string })[]>`
      select app_id, users, records, file_ids, invite_ids from team_qa_snapshots
      where project_id = ${project.id} for update`;

    if (!snapshot) {
      return { restored: false as const };
    }

    const plan = await putQaSnapshotBack(tx as unknown as Sql, snapshot.app_id, snapshot);
    await tx`delete from team_qa_snapshots where project_id = ${project.id}`;

    return {
      restored: true as const,
      removed: plan.deleteUsers.length + plan.deleteRecords.length + plan.deleteFiles.length,
      putBack: plan.putUsers.length + plan.putRecords.length,
    };
  });
}

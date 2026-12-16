import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import postgres from 'postgres';
import {
  ensureBackupTables,
  KEEP_BACKUPS,
  listBackups,
  restoreBackup,
  snapshotProd,
} from '../app/lib/.server/team/app-backups-sql.ts';

/*
 * Backups of an app's Prod data (taken before every promote and roll back)
 * and restoring them, against a real database. Uses the Studio's own SQL
 * (app/lib/.server/team/app-backups-sql.ts). Runs only with TEST_DATABASE_URL
 * pointing at a throwaway database (the tables in it are dropped and recreated):
 *   TEST_DATABASE_URL=postgres://localhost/apphost_test node --test
 */

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the backup tests';

let sql;
let appId;
let otherAppId;
let adminId;

before(async () => {
  if (!url) {
    return;
  }

  const admin = postgres(url, { max: 1, onnotice: () => undefined });
  await admin`drop schema if exists devr_backups_test cascade`;
  await admin`create schema devr_backups_test`;
  await admin.end({ timeout: 2 });

  sql = postgres(url, { max: 2, onnotice: () => undefined, connection: { search_path: 'devr_backups_test' } });

  await sql`create table team_users (id uuid primary key default gen_random_uuid(), name text not null default '')`;
  await sql`create table studio_apps (id uuid primary key default gen_random_uuid(), slug text not null unique)`;
  await sql`
    create table app_users (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null, email text not null,
      name text not null default '', password_hash text not null, role text not null,
      disabled boolean not null default false, created_at timestamptz not null default now(),
      last_login_at timestamptz, unique (app_id, env, email))`;
  await sql`
    create table app_sessions (token_hash text primary key,
      user_id uuid not null references app_users(id) on delete cascade, expires_at timestamptz not null)`;
  await sql`
    create table app_records (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null, collection text not null,
      owner_id uuid references app_users(id) on delete set null, data jsonb not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now())`;
  await sql`
    create table app_files (id uuid primary key default gen_random_uuid(),
      app_id uuid not null references studio_apps(id) on delete cascade, env text not null,
      owner_id uuid references app_users(id) on delete set null, name text not null, type text not null,
      size integer not null, public boolean not null default false, data bytea not null,
      created_at timestamptz not null default now())`;

  await ensureBackupTables(sql);
  await ensureBackupTables(sql); // idempotent
});

after(async () => {
  await sql?.unsafe('drop schema if exists devr_backups_test cascade').catch(() => undefined);
  await sql?.end({ timeout: 2 });
});

beforeEach(async () => {
  if (!url) {
    return;
  }

  await sql`delete from studio_apps`;
  await sql`delete from team_users`;
  [{ id: adminId }] = await sql`insert into team_users (name) values ('Mona') returning id`;
  [{ id: appId }] = await sql`insert into studio_apps (slug) values ('notes') returning id`;
  [{ id: otherAppId }] = await sql`insert into studio_apps (slug) values ('other') returning id`;
});

async function addUser(app, env, email) {
  const [user] = await sql`
    insert into app_users (app_id, env, email, password_hash, role)
    values (${app}, ${env}, ${email}, 'pbkdf2$1$a$b', 'member') returning id`;
  return user.id;
}

async function addNote(app, env, owner, title) {
  const [record] = await sql`
    insert into app_records (app_id, env, collection, owner_id, data)
    values (${app}, ${env}, 'notes', ${owner}, ${sql.json({ title })}) returning id`;
  return record.id;
}

async function prodNotes(app = appId) {
  const rows = await sql`
    select data->>'title' as title from app_records where app_id = ${app} and env = 'prod' order by data->>'title'`;
  return rows.map((row) => row.title);
}

test('nothing to back up yet: no backup', { skip }, async () => {
  assert.equal(await snapshotProd(sql, { appId, reason: 'publish' }), null);
  assert.deepEqual(await listBackups(sql, appId), []);
});

test('a backup copies Prod users, records and file details only', { skip }, async () => {
  const ana = await addUser(appId, 'prod', 'ana@example.com');
  await addNote(appId, 'prod', ana, 'Groceries');
  await addNote(appId, 'prod', null, 'Public note');
  await addNote(appId, 'dev', null, 'Dev only');
  await addNote(otherAppId, 'prod', null, 'Other app');
  await sql`
    insert into app_files (app_id, env, owner_id, name, type, size, data)
    values (${appId}, 'prod', ${ana}, 'receipt.pdf', 'application/pdf', 3, '\\x010203')`;

  const backup = await snapshotProd(sql, { appId, reason: 'publish', releaseNumber: 4, userId: adminId, userName: 'Mona' });

  assert.equal(backup.users, 1);
  assert.equal(backup.records, 2);
  assert.equal(backup.files, 1);
  assert.equal(backup.releaseNumber, 4);
  assert.equal(backup.createdBy, 'Mona');
  assert.ok(backup.bytes > 0);

  const [list] = await listBackups(sql, appId);
  assert.equal(list.id, backup.id);
  assert.deepEqual(await listBackups(sql, otherAppId), []);

  // File bytes are not copied: only their details.
  const columns = await sql`select column_name from information_schema.columns where table_name = 'app_backup_files'`;
  assert.ok(!columns.some((column) => column.column_name === 'data'));
});

test('restoring puts Prod back exactly and keeps a copy of what it replaced', { skip }, async () => {
  const ana = await addUser(appId, 'prod', 'ana@example.com');
  const ben = await addUser(appId, 'prod', 'ben@example.com');
  await sql`insert into app_sessions (token_hash, user_id, expires_at) values ('ana-session', ${ana}, now() + interval '1 day')`;
  const groceries = await addNote(appId, 'prod', ana, 'Groceries');
  await addNote(appId, 'prod', ben, 'Ideas');
  const [file] = await sql`
    insert into app_files (app_id, env, owner_id, name, type, size, data)
    values (${appId}, 'prod', ${ana}, 'receipt.pdf', 'application/pdf', 3, '\\x010203') returning id`;
  await addNote(appId, 'dev', null, 'Dev only');
  await addNote(otherAppId, 'prod', null, 'Other app');

  const backup = await snapshotProd(sql, { appId, reason: 'publish', releaseNumber: 4 });

  // The bad update: a note deleted, one changed, a person removed, a newcomer, emails swapped, a file renamed.
  await sql`delete from app_records where id = ${groceries}`;
  await sql`update app_records set data = ${sql.json({ title: 'Ideas (edited)' })} where app_id = ${appId} and env = 'prod'`;
  await sql`delete from app_users where id = ${ben}`;
  const cara = await addUser(appId, 'prod', 'cara@example.com');
  await addNote(appId, 'prod', cara, 'Cara note');
  await sql`update app_users set email = 'ben@example.com' where id = ${ana}`;
  await sql`update app_files set name = 'renamed.pdf', public = true where id = ${file.id}`;
  await sql`
    insert into app_files (app_id, env, name, type, size, data)
    values (${appId}, 'prod', 'new.png', 'image/png', 1, '\\x00')`;

  const result = await restoreBackup(sql, { appId, backupId: backup.id, userId: adminId, userName: 'Mona' });

  assert.deepEqual(await prodNotes(), ['Groceries', 'Ideas']);
  assert.equal(result.records, 2);
  assert.equal(result.users, 2);
  assert.equal(result.files, 1);
  assert.equal(result.missingFiles, 0);

  const users = await sql`select id, email from app_users where app_id = ${appId} and env = 'prod' order by email`;
  assert.deepEqual(
    users.map((user) => [user.id, user.email]),
    [
      [ana, 'ana@example.com'],
      [ben, 'ben@example.com'],
    ],
  );

  // Owners come back, Ana is still signed in, the newcomer and her note are gone.
  const owners = await sql`
    select data->>'title' as title, owner_id from app_records where app_id = ${appId} and env = 'prod' order by 1`;
  assert.deepEqual(
    owners.map((row) => row.owner_id),
    [ana, ben],
  );
  assert.equal((await sql`select count(*)::int as n from app_sessions where token_hash = 'ana-session'`)[0].n, 1);
  assert.equal((await sql`select count(*)::int as n from app_users where id = ${cara}`)[0].n, 0);

  // File details come back; a file uploaded since stays.
  const [restoredFile] = await sql`select name, public from app_files where id = ${file.id}`;
  assert.deepEqual({ ...restoredFile }, { name: 'receipt.pdf', public: false });
  assert.equal((await sql`select count(*)::int as n from app_files where app_id = ${appId} and env = 'prod'`)[0].n, 2);

  // Dev and other apps are untouched.
  assert.deepEqual(
    (await sql`select data->>'title' as t from app_records where env = 'dev'`).map((row) => row.t),
    ['Dev only'],
  );
  assert.deepEqual(await prodNotes(otherAppId), ['Other app']);

  // The restore can itself be undone.
  assert.equal(result.safetyBackup.reason, 'before-restore');
  assert.equal(result.safetyBackup.records, 2);
  await restoreBackup(sql, { appId, backupId: result.safetyBackup.id });
  assert.deepEqual(await prodNotes(), ['Cara note', 'Ideas (edited)']);
});

test('a file deleted since the backup is counted as not recoverable', { skip }, async () => {
  const ana = await addUser(appId, 'prod', 'ana@example.com');
  const [file] = await sql`
    insert into app_files (app_id, env, owner_id, name, type, size, data)
    values (${appId}, 'prod', ${ana}, 'a.txt', 'text/plain', 1, '\\x00') returning id`;
  const backup = await snapshotProd(sql, { appId, reason: 'publish' });

  await sql`delete from app_files where id = ${file.id}`;

  const result = await restoreBackup(sql, { appId, backupId: backup.id });
  assert.equal(result.missingFiles, 1);
});

test('a backup of another app cannot be restored here', { skip }, async () => {
  await addNote(otherAppId, 'prod', null, 'Other app');
  const backup = await snapshotProd(sql, { appId: otherAppId, reason: 'publish' });

  await assert.rejects(() => restoreBackup(sql, { appId, backupId: backup.id }), /no longer exists/);
});

test('keeps the newest backups, and never prunes the one being restored', { skip }, async () => {
  await addNote(appId, 'prod', null, 'First');
  const oldest = await snapshotProd(sql, { appId, reason: 'publish', releaseNumber: 1 });
  await sql`update app_backups set created_at = now() - interval '1 day' where id = ${oldest.id}`;
  await sql`update app_records set data = ${sql.json({ title: 'Later' })} where app_id = ${appId}`;

  for (let index = 2; index <= KEEP_BACKUPS; index++) {
    await snapshotProd(sql, { appId, reason: 'publish', releaseNumber: index });
  }

  assert.equal((await listBackups(sql, appId)).length, KEEP_BACKUPS);

  // A 21st backup (the safety copy) would push the oldest out: it stays because it is being restored.
  await restoreBackup(sql, { appId, backupId: oldest.id });
  assert.deepEqual(await prodNotes(), ['First']);

  await snapshotProd(sql, { appId, reason: 'publish', releaseNumber: 99 });
  const kept = await listBackups(sql, appId);
  assert.equal(kept.length, KEEP_BACKUPS);
  assert.equal(kept[0].releaseNumber, 99);
});

import { describe, expect } from 'vitest';
import type { TeamUser } from './auth';
import {
  getRemixPage,
  getSharePage,
  getWorkspacePrefs,
  ogCardFor,
  remixApp,
  setMadeWithBadge,
  setShareLink,
  updateListing,
} from './sharing';
import { type Sql } from './sql';
import { afterAll, beforeAll, it, ownerSql } from '~/lib/.server/team/org.test-helper';
import { getMessageText } from '~/lib/persistence/messageMigration';

/*
 * Remix and share links against a real database (the schema is the
 * Studio's own). Runs only with TEST_DATABASE_URL pointing at a throwaway
 * database; its Devr tables are emptied first:
 *   TEST_DATABASE_URL=postgres://localhost/devr_test npx vitest run sharing.pg
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url, APP_HOST_URL: 'https://apps.test' };
const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);

const ANTHROPIC = `sk-ant-api03-${'z'.repeat(40)}`;

const users: Record<'owner' | 'teammate' | 'admin', TeamUser> = {} as never;

async function addUser(sql: Sql, key: keyof typeof users, role: 'admin' | 'member') {
  const [row] = await sql<{ id: string }[]>`
    insert into team_users (email, name, password_hash, role)
    values (${`${key}@example.com`}, ${key[0].toUpperCase() + key.slice(1)}, 'x', ${role}) returning id`;
  users[key] = { id: row.id, email: `${key}@example.com`, name: key, role, orgId: 'default' };
}

async function addApp(
  sql: Sql,
  { project, slug, access, envs = ['dev'] }: { project: string; slug: string; access: string; envs?: string[] },
) {
  await sql`
    insert into team_projects (id, url_id, description, messages, timestamp, owner_id, team_access)
    values (${project}, ${project}, ${`${slug} app`}, ${sql.json([
      {
        id: 'm1',
        role: 'user',
        content: `Build it\n\n# ${slug}\n\nTracks ${slug} for the team.\n<!-- devr-brief {"stack":{},"needs":{},"category":"Operations"} -->`,
      },
    ] as never)}, ${new Date().toISOString()}, ${users.owner.id}, ${access})`;

  const [app] = await sql<{ id: string }[]>`
    insert into studio_apps (project_id, slug, name, created_by) values (${project}, ${slug}, ${slug}, ${users.owner.id})
    returning id`;
  const [release] = await sql<{ id: string }[]>`
    insert into studio_app_releases (app_id, number, file_count, total_bytes) values (${app.id}, 1, 1, 10) returning id`;

  for (const appEnv of envs) {
    await sql`insert into studio_app_envs (app_id, env, release_id) values (${app.id}, ${appEnv}, ${release.id})`;
  }

  return app.id;
}

describe.skipIf(!url)('remix and share (Postgres)', () => {
  let openAppId: string;

  beforeAll(async () => {
    await run(async (sql) => {
      await sql`truncate team_users, team_projects, studio_apps, team_project_snapshots, workspace_prefs, team_audit cascade`;
      await addUser(sql, 'owner', 'member');
      await addUser(sql, 'teammate', 'member');
      await addUser(sql, 'admin', 'admin');

      openAppId = await addApp(sql, { project: 'p-open', slug: 'rooms', access: 'edit', envs: ['dev', 'prod'] });
      await addApp(sql, { project: 'p-private', slug: 'payroll', access: 'none' });

      // Never published.
      await sql`
        insert into team_projects (id, description, messages, timestamp, owner_id) values ('p-new', 'new', '[]', 'x', ${users.owner.id})`;
      await sql`insert into studio_apps (project_id, slug, name) values ('p-new', 'unpublished', 'unpublished')`;

      await sql`
        insert into team_project_snapshots (chat_id, message_id, snapshot) values ('p-open', '', ${sql.json({
          chatIndex: 'm1',
          files: {
            '/home/project/package.json': { type: 'file', content: '{"name":"rooms"}', isBinary: false },
            '/home/project/src/App.tsx': { type: 'file', content: `const k = "${ANTHROPIC}";`, isBinary: false },
            '/home/project/.env': { type: 'file', content: `KEY=${ANTHROPIC}`, isBinary: false },
            '/home/project/data/rooms.sqlite': { type: 'file', content: 'rows', isBinary: false },
          },
        } as never)})`;

      // The original's data and secrets, which must stay behind.
      await sql`
        insert into app_records (app_id, env, collection, data) values (${openAppId}, 'dev', 'bookings', '{"who":"Mona"}')`;
    });
  });

  afterAll(async () => {
    await run((sql) => sql`truncate team_users, team_projects, studio_apps, workspace_prefs cascade`);
  });

  it('lets only the owner or an admin change the listing', async () => {
    await expect(run((sql) => updateListing(sql, env, users.teammate, 'p-open', { remixable: true }))).rejects.toThrow(
      /owner or an admin/,
    );
    await expect(run((sql) => updateListing(sql, env, users.teammate, 'p-private', {}))).rejects.toThrow(
      /Unknown project/,
    );
  });

  it('remixes the code only, credits the original and leaves data and secrets behind', async () => {
    // Not remixable, but the teammate can open the project: allowed.
    const copy = await remixApp(env, users.teammate, 'rooms');
    expect(copy).toMatchObject({ name: 'rooms app (remix)', files: 2, skipped: { secret: 1, data: 1, binary: 0 } });

    const [project] = await run(
      (sql) => sql<{ owner_id: string; messages: unknown[]; remix_of: string; description: string }[]>`
        select owner_id, messages, remix_of, description from team_projects where id = ${copy.id}`,
    );

    const text = project.messages.map((message) => getMessageText(message as never)).join('\n');

    expect(project.owner_id).toBe(users.teammate.id);
    expect(project.remix_of).toBe(openAppId);
    expect(text).toContain('Remix “rooms app” by Owner');
    expect(text).toContain('filePath="src/App.tsx"');
    expect(text).not.toContain(ANTHROPIC);
    expect(text).not.toContain('rooms.sqlite');
    expect(text).not.toContain('filePath=".env"');

    const leftovers = await run(
      (sql) => sql<{ apps: number; snapshots: number; records: number }[]>`
        select
          (select count(*)::int from studio_apps where project_id = ${copy.id}) as apps,
          (select count(*)::int from team_project_snapshots where chat_id = ${copy.id}) as snapshots,
          (select count(*)::int from app_records) as records`,
    );

    // No published app, backend data or saved files of its own: only the original keeps its records.
    expect(leftovers[0]).toEqual({ apps: 0, snapshots: 0, records: 1 });

    const [{ remix_count: remixCount }] = await run(
      (sql) => sql<{ remix_count: number }[]>`select remix_count from studio_apps where slug = 'rooms'`,
    );
    expect(remixCount).toBe(1);
  });

  it('refuses to remix a private app that is not remixable', async () => {
    await run((sql) => updateListing(sql, env, users.owner, 'p-private', { remixable: false }));
    await expect(remixApp(env, users.teammate, 'payroll')).rejects.toThrow(/not made it remixable/);
    expect(await run((sql) => getRemixPage(sql, env, 'payroll'))).toBeNull();
  });

  it('serves a remix page only for remixable apps', async () => {
    expect(await run((sql) => getRemixPage(sql, env, 'rooms'))).toBeNull();
    await run((sql) => updateListing(sql, env, users.owner, 'p-open', { remixable: true }));
    expect(await run((sql) => getRemixPage(sql, env, 'rooms'))).toMatchObject({ name: 'rooms app', author: 'Owner' });
  });

  it('shares a link to Dev that can be turned off', async () => {
    await expect(run((sql) => setShareLink(sql, env, users.owner, 'p-new', 'create'))).rejects.toThrow(/Dev first/);

    const listing = await run((sql) => setShareLink(sql, env, users.teammate, 'p-open', 'create'));
    const token = listing!.shareToken!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{24}$/);

    const page = await run((sql) => getSharePage(sql, env, token));
    expect(page).toMatchObject({ slug: 'rooms', previewUrl: 'https://apps.test/_dev/rooms/' });
    expect(await run((sql) => ogCardFor(sql, env, 'share', token))).toMatchObject({ name: 'rooms app' });

    await run((sql) => setShareLink(sql, env, users.owner, 'p-open', 'revoke'));
    expect(await run((sql) => getSharePage(sql, env, token))).toBeNull();
  });

  it('gives share cards only for apps meant to be seen', async () => {
    expect(await run((sql) => ogCardFor(sql, env, 'app', 'rooms'))).not.toBeNull();
    expect(await run((sql) => ogCardFor(sql, env, 'app', 'payroll'))).toBeNull();
    expect(await run((sql) => ogCardFor(sql, env, 'app', '../x'))).toBeNull();
  });

  it('keeps the badge on until an admin turns it off', async () => {
    expect(await run((sql) => getWorkspacePrefs(sql))).toEqual({ madeWithBadge: true });
    await expect(run((sql) => setMadeWithBadge(sql, users.owner, false))).rejects.toThrow(/Only an admin/);

    await run((sql) => setMadeWithBadge(sql, users.admin, false));
    expect(await run((sql) => getWorkspacePrefs(sql))).toEqual({ madeWithBadge: false });
  });
});

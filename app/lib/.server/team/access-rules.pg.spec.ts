import { describe, expect } from 'vitest';
import { getAppAdmin, getAppFile } from './app-admin';
import {
  createPasswordReset,
  createSession,
  getUserForToken,
  signOutMember,
  updateMember,
  type TeamUser,
} from './auth';
import { listProjectCards } from './projects';
import { type Sql } from './sql';
import { runStoreOperation } from './store';
import { ApiError } from '~/lib/.server/api/errors';
import { prepareSideCall } from '~/lib/.server/chat/ai-access';
import { isViewOnly } from '~/lib/.server/chat/team-data';
import { beforeEach, it, ownerSql } from '~/lib/.server/team/org.test-helper';

/*
 * Who may take over an account, see a live app's customer data, or read the team's
 * email addresses, against a real database.
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database; its tables are emptied first.
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url };
const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);
const FILE = '11111111-1111-4111-8111-111111111111';

type Person = 'owner' | 'admin' | 'admin2' | 'maker' | 'member';

const ROLES = { owner: 'owner', admin: 'admin', admin2: 'admin', maker: 'member', member: 'member' } as const;

describe.skipIf(!url)('access rules (Postgres)', () => {
  const users = {} as Record<Person, TeamUser>;

  beforeEach(async () => {
    await run(async (sql) => {
      await sql`truncate team_users, team_projects, studio_apps, team_sessions, team_password_resets, team_audit cascade`;

      for (const [name, role] of Object.entries(ROLES) as [Person, TeamUser['role']][]) {
        const [row] = await sql<{ id: string }[]>`
          insert into team_users (email, name, password_hash, role)
          values (${`${name}@example.com`}, ${name}, 'x', ${role}) returning id`;
        users[name] = { id: row.id, email: `${name}@example.com`, name, role, orgId: 'default' };
      }

      await sql`
        insert into team_projects (id, url_id, description, messages, timestamp, owner_id, team_access)
        values ('p1', 'p1', 'Shop', '[]', ${new Date().toISOString()}, ${users.maker.id}, 'edit')`;
      await sql`insert into team_project_members (project_id, user_id, role) values ('p1', ${users.member.id}, 'editor')`;

      const [app] = await sql<{ id: string }[]>`
        insert into studio_apps (project_id, slug, name) values ('p1', 'shop', 'shop') returning id`;

      for (const appEnv of ['dev', 'prod']) {
        await sql`
          insert into app_users (app_id, env, email, name, password_hash, role)
          values (${app.id}, ${appEnv}, ${`${appEnv}-customer@example.com`}, 'C', 'x', 'user')`;
      }
    });
  });

  it('lets an admin reset or sign out members only; the owner also admins', async () => {
    const { owner, admin, admin2, member } = users;

    for (const target of [owner, admin2, admin]) {
      expect((await createPasswordReset(env, admin, target.id)).ok).toBe(false);
      expect(await signOutMember(env, admin, target.id)).toBeTruthy();
    }

    const [{ count }] = await run(
      (sql) => sql<{ count: number }[]>`select count(*)::int as count from team_password_resets`,
    );
    expect(count).toBe(0);

    expect((await createPasswordReset(env, admin, member.id)).ok).toBe(true);
    expect((await createPasswordReset(env, owner, admin.id)).ok).toBe(true);
    expect((await createPasswordReset(env, member, users.maker.id)).ok).toBe(false);
  });

  it('lets the project’s owner or an admin delete it, and only an admin once it has no owner', async () => {
    const { owner, admin, maker, member } = users;

    const canDelete = async (user: TeamUser) => {
      const cards = await run((sql) => listProjectCards(sql, env, user));
      return cards.find((card) => card.ref === 'p1')!.canDelete;
    };

    const remove = (user: TeamUser) => run((sql) => runStoreOperation(sql, user, 'deleteChat', { id: 'p1' }));

    expect(await canDelete(maker)).toBe(true);
    expect(await canDelete(owner)).toBe(true);
    expect(await canDelete(member)).toBe(false);

    await run((sql) => sql`update team_projects set owner_id = null where id = 'p1'`);

    // Anyone may change it now, but the page offers Delete only where the server allows it.
    expect(await canDelete(member)).toBe(false);
    expect(await canDelete(admin)).toBe(true);
    await expect(remove(member)).rejects.toThrow();
    await expect(remove(admin)).resolves.not.toThrow();
  });

  it('refuses AI work in a project the person may only view, and nowhere else', async () => {
    const { maker, member } = users;
    await run((sql) => sql`update team_projects set team_access = 'view' where id = 'p1'`);
    await run((sql) => sql`update team_project_members set role = 'viewer' where project_id = 'p1'`);

    expect(await isViewOnly(env, member, 'p1')).toBe(true);
    expect(await isViewOnly(env, maker, 'p1')).toBe(false);
    expect(await isViewOnly(env, member, 'a-new-project')).toBe(false);
    expect(await isViewOnly(env, member, undefined)).toBe(false);

    const refused = await prepareSideCall({
      teamEnv: env,
      teamUser: member,
      env,
      cookieHeader: null,
      routeTask: 'fast' as never,
      usageTask: 'enhance',
      picked: { model: 'auto', provider: 'Anthropic' },
      projectId: 'p1',
    });
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ code: 'view_only' });
  });

  it('keeps the owner signed in when an admin tries to sign them out', async () => {
    const token = await run((sql) => createSession(sql, users.owner.id, { ip: '127.0.0.1', userAgent: 'test' }));
    await signOutMember(env, users.admin, users.owner.id);
    expect((await run((sql) => getUserForToken(sql, token)))?.id).toBe(users.owner.id);
  });

  it('does not let an admin demote or remove another admin to get round that', async () => {
    const { owner, admin, admin2 } = users;
    expect(await updateMember(env, admin, admin2.id, { role: 'member' })).toMatch(/Only the owner/);
    expect(await updateMember(env, admin, admin2.id, { disabled: true })).toMatch(/Only the owner/);
    expect(await updateMember(env, owner, admin2.id, { role: 'member' })).toBeNull();
  });

  it('shows Prod’s users and files only to the project owner and admins', async () => {
    const open = (user: TeamUser, appEnv: string) => run((sql) => getAppAdmin(sql, user, 'shop', appEnv));

    await expect(open(users.member, 'prod')).rejects.toMatchObject({ status: 403 });
    await expect(run((sql) => getAppFile(sql, users.member, 'shop', 'prod', FILE))).rejects.toMatchObject({
      status: 403,
    });

    const dev = await open(users.member, 'dev');
    expect(dev).toMatchObject({ canManage: true, canManageProd: false });
    expect(dev.users.map((row) => row.email)).toEqual(['dev-customer@example.com']);

    for (const user of [users.maker, users.admin, users.owner]) {
      const prod = await open(user, 'prod');
      expect(prod.canManageProd).toBe(true);
      expect(prod.users.map((row) => row.email)).toEqual(['prod-customer@example.com']);
    }
  });

  it('gives email addresses only to people who can change sharing', async () => {
    const sharing = (user: TeamUser) => run((sql) => runStoreOperation(sql, user, 'getSharing', { id: 'p1' }));

    const seen = await sharing(users.member);
    expect(seen).toMatchObject({ canManage: false, canInviteToTeam: false, teammates: [] });
    expect(JSON.stringify(seen)).not.toContain('@');

    expect(JSON.stringify(await sharing(users.maker))).toContain('admin@example.com');
    expect(await sharing(users.admin)).toMatchObject({ canManage: true, canInviteToTeam: true });
  });
});

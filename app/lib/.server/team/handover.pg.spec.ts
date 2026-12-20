import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LoaderFunctionArgs } from 'react-router';
import { describe, expect } from 'vitest';
import { createSession, getUserForToken, SESSION_COOKIE, transferOwnership, type TeamUser } from './auth';
import type { ProviderIdentity } from './oauth';
import { confirmIdentity, handoverConfirmation } from './oauth-signin';
import { hashPassword, unusablePasswordHash } from './password';
import { type Sql } from './sql';
import { afterAll, beforeAll, beforeEach, it, ownerSql } from '~/lib/.server/team/org.test-helper';
import { loader as startSignIn } from '~/routes/auth.$provider';
import { loader as finishSignIn } from '~/routes/auth.$provider.callback';

/*
 * Handing over ownership, for owners with a password and owners who only sign in with
 * Google or GitHub. Runs only with TEST_DATABASE_URL pointing at a throwaway database;
 * its tables are emptied first.
 */

const url = process.env.TEST_DATABASE_URL;

const env: Record<string, string | undefined> = {
  DATABASE_URL: url,
  GITHUB_OAUTH_CLIENT_ID: 'id',
  GITHUB_OAUTH_CLIENT_SECRET: 'secret',
};

const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);
const meta = { ip: '10.1.0.1', userAgent: 'test' };
const PASSWORD = 'owner-password-123';
const OTHER_ORG = 'handover-other';

const github = (subject: string, email = 'owner@example.com'): ProviderIdentity => ({
  provider: 'github',
  subject,
  email,
  name: 'From GitHub',
});

describe.skipIf(!url)('handing over ownership (Postgres)', () => {
  let owner: TeamUser;
  let admin: TeamUser;
  let member: TeamUser;
  let outsider: TeamUser;
  let token: string;

  /** owner@ signs in only with GitHub account 1; admin@ with GitHub account 2. */
  beforeEach(async () => {
    const hash = await hashPassword(PASSWORD);

    await run(async (sql) => {
      await sql`truncate team_users, team_identities, team_audit, team_login_attempts, team_sessions cascade`;
      await sql`
        insert into organizations (id, slug, name) values (${OTHER_ORG}, ${OTHER_ORG}, 'Other team')
        on conflict (id) do nothing`;

      const add = async (name: string, role: TeamUser['role'], password: string, orgId = 'default') => {
        const email = `${name}@example.com`;

        const [row] = await sql<{ id: string }[]>`
          insert into team_users (org_id, email, name, password_hash, role)
          values (${orgId}, ${email}, ${name}, ${password}, ${role}) returning id`;

        return { id: row.id, email, name, role };
      };

      owner = await add('owner', 'owner', unusablePasswordHash());
      admin = await add('admin', 'admin', unusablePasswordHash());
      member = await add('member', 'member', hash);
      outsider = await add('outsider', 'member', hash, OTHER_ORG);
      await sql`
        insert into team_identities (provider, subject, user_id, email)
        values ('github', '1', ${owner.id}, ${owner.email}), ('github', '2', ${admin.id}, ${admin.email})`;
      token = await createSession(sql, owner.id, meta);
    });
  });

  const roles = async () => {
    const rows = await run(
      (sql) => sql<{ name: string; role: string }[]>`select name, role from team_users where org_id = 'default'`,
    );

    return Object.fromEntries(rows.map((row) => [row.name, row.role]));
  };

  const UNCHANGED = { owner: 'owner', admin: 'admin', member: 'member' };

  const handOver = (to = member.id, sessionToken = token) => transferOwnership(env, owner, to, { sessionToken }, meta);

  it('refuses an owner with no password until they confirm, then hands over once', async () => {
    expect(await handOver()).toMatch(/Confirm it’s you/);
    expect(await transferOwnership(env, owner, member.id, { password: 'anything', sessionToken: token })).toMatch(
      /Confirm it’s you/,
    );
    expect(await roles()).toEqual(UNCHANGED);

    expect(await confirmIdentity(env, github('1'), token, meta)).toEqual({ ok: true });
    expect(await handoverConfirmation(env, owner, token)).toEqual({
      method: 'provider',
      providers: ['github'],
      confirmed: true,
    });
    expect(await handOver()).toBeNull();
    expect(await roles()).toEqual({ owner: 'admin', admin: 'admin', member: 'owner' });

    const [org] = await run((sql) => sql`select owner_id from organizations where id = 'default'`);
    expect(org.owner_id).toBe(member.id);

    const [session] = await run(
      (sql) => sql`select identity_confirmed_at from team_sessions where user_id = ${owner.id}`,
    );
    expect(session.identity_confirmed_at).toBeNull();

    const actions = await run((sql) => sql<{ action: string }[]>`select action from team_audit order by id`);
    expect(actions.map((row) => row.action)).toEqual(['identity.confirm', 'owner.transfer']);

    // The old owner's request still says "owner"; the database knows better.
    expect(await handOver(admin.id)).toMatch(/Only/);
  });

  it('accepts only a provider account connected to the person signed in', async () => {
    // Someone else's GitHub, even with the owner's email on it, and a colleague's.
    for (const identity of [github('999'), github('2', 'admin@example.com')]) {
      const answer = await confirmIdentity(env, identity, token, meta);
      expect(answer.ok).toBe(false);
      expect('error' in answer && answer.error).toContain('owner@example.com');
    }

    expect((await confirmIdentity(env, github('1'), 'no-such-session', meta)).ok).toBe(false);
    expect((await confirmIdentity(env, github('1'), undefined, meta)).ok).toBe(false);
    expect(await handOver()).toMatch(/Confirm it’s you/);

    // Nothing was connected or signed in along the way.
    const [{ count }] = await run((sql) => sql`select count(*)::int as count from team_identities`);
    expect(count).toBe(2);

    const [{ sessions }] = await run((sql) => sql`select count(*)::int as sessions from team_sessions`);
    expect(sessions).toBe(1);
  });

  it('counts only in the session that confirmed', async () => {
    const elsewhere = await run((sql) => createSession(sql, owner.id, meta));
    await confirmIdentity(env, github('1'), token, meta);

    expect(await handOver(member.id, elsewhere)).toMatch(/Confirm it’s you/);
    expect(await transferOwnership(env, owner, member.id, {}, meta)).toMatch(/Confirm it’s you/);
    expect(await handOver()).toBeNull();
  });

  it('stops counting after ten minutes', async () => {
    await confirmIdentity(env, github('1'), token, meta);
    await run((sql) => sql`update team_sessions set identity_confirmed_at = now() - interval '11 minutes'`);

    expect(await handoverConfirmation(env, owner, token)).toMatchObject({ confirmed: false });
    expect(await handOver()).toMatch(/Confirm it’s you/);
    expect(await roles()).toEqual(UNCHANGED);
  });

  it('goes only to an active person on the same team, without using up the confirmation', async () => {
    await confirmIdentity(env, github('1'), token, meta);
    await run((sql) => sql`update team_users set disabled = true where id = ${admin.id}`);

    expect(await handOver(admin.id)).toMatch(/active member/);
    expect(await handOver(outsider.id)).toMatch(/active member/);
    expect(await handOver(owner.id)).toMatch(/someone else/);
    expect(await handOver('not-an-id')).toMatch(/someone else/);
    expect(await roles()).toEqual(UNCHANGED);
    expect(await handOver(member.id)).toBeNull();
  });

  it('an admin who confirms still cannot hand over', async () => {
    const adminToken = await run((sql) => createSession(sql, admin.id, meta));
    expect(await confirmIdentity(env, github('2', admin.email), adminToken, meta)).toEqual({ ok: true });

    const proof = { sessionToken: adminToken };
    expect(await transferOwnership(env, admin, member.id, proof)).toMatch(/Only/);
    expect(await transferOwnership(env, { ...admin, role: 'owner' }, member.id, proof)).toMatch(/Only/);
    expect(await roles()).toEqual(UNCHANGED);
  });

  it('an owner with a password uses it: confirming with a provider does not replace it', async () => {
    await run(
      async (sql) => sql`update team_users set password_hash = ${await hashPassword(PASSWORD)} where id = ${owner.id}`,
    );
    await confirmIdentity(env, github('1'), token, meta);

    expect(await handoverConfirmation(env, owner, token)).toEqual({ method: 'password' });
    expect(await handOver()).toMatch(/password/);
    expect(await transferOwnership(env, owner, member.id, { password: 'wrong' })).toMatch(/password/);
    expect(await transferOwnership(env, owner, member.id, { password: PASSWORD })).toBeNull();
  });

  it('two handovers at once leave exactly one owner', async () => {
    await run(
      async (sql) => sql`update team_users set password_hash = ${await hashPassword(PASSWORD)} where id = ${owner.id}`,
    );

    const proof = { password: PASSWORD };

    const answers = await Promise.all([
      transferOwnership(env, owner, member.id, proof),
      transferOwnership(env, owner, admin.id, proof),
    ]);

    expect(answers.filter((answer) => answer === null)).toHaveLength(1);
    expect(answers.filter((answer) => answer !== null)[0]).toMatch(/Only/);
    expect(Object.values(await roles()).filter((role) => role === 'owner')).toHaveLength(1);
  });

  describe('through GitHub and back', () => {
    let server: Server;
    let account = { id: 1, email: 'owner@example.com' };

    beforeAll(async () => {
      server = createServer((request, response) => {
        const path = (request.url ?? '').split('?')[0];
        response.setHeader('Content-Type', 'application/json');

        if (path === '/github/token') {
          response.end(JSON.stringify({ access_token: 'fake', token_type: 'bearer' }));
        } else if (path === '/github/api/user/emails') {
          response.end(JSON.stringify([{ email: account.email, primary: true, verified: true }]));
        } else {
          response.end(JSON.stringify({ id: account.id, login: 'someone', name: 'Someone' }));
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      env.DEVR_OAUTH_FAKE_PROVIDER = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(() => {
      delete env.DEVR_OAUTH_FAKE_PROVIDER;
      server.close();
    });

    const back = '/team?tab=organization&owner=someone';

    async function roundTrip() {
      const user = await run((sql) => getUserForToken(sql, token));

      const args = (address: string, cookie: string) =>
        ({
          request: new Request(`http://localhost${address}`, { headers: { Cookie: cookie } }),
          params: { provider: 'github' },
          context: { cloudflare: { env }, teamUser: user },
        }) as unknown as LoaderFunctionArgs;

      const session = `${SESSION_COOKIE}=${token}`;

      const started = await startSignIn(args(`/auth/github?intent=confirm&next=${encodeURIComponent(back)}`, session));

      const state = new URL(started.headers.get('Location') ?? '').searchParams.get('state');
      const flow = (started.headers.get('Set-Cookie') ?? '').split(';')[0];

      return finishSignIn(args(`/auth/github/callback?code=c&state=${state}`, `${session}; ${flow}`));
    }

    it('comes back to the form confirmed, in the same session', async () => {
      account = { id: 1, email: 'owner@example.com' };

      const answer = (await roundTrip()) as Response;
      expect(answer.status).toBe(302);
      expect(answer.headers.get('Location')).toBe(back);
      expect(answer.headers.getSetCookie().join()).not.toContain(SESSION_COOKIE);
      expect(await handOver()).toBeNull();
    });

    it('explains a different GitHub account, and changes nothing', async () => {
      account = { id: 77, email: 'stranger@example.com' };

      const answer = (await roundTrip()) as unknown as { data: { error: string; back: string; confirming: boolean } };
      expect(answer.data).toMatchObject({ back, confirming: true });
      expect(answer.data.error).toContain('stranger@example.com');
      expect(await handOver()).toMatch(/Confirm it’s you/);
    });

    it('asks someone signed out to sign in first', async () => {
      const answer = await startSignIn({
        request: new Request(`http://localhost/auth/github?intent=confirm&next=${encodeURIComponent(back)}`),
        params: { provider: 'github' },
        context: { cloudflare: { env }, teamUser: null },
      } as unknown as LoaderFunctionArgs);

      expect(answer.headers.get('Location')).toBe(`/login?next=${encodeURIComponent(back)}`);
    });
  });
});

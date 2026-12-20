import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { describe, expect } from 'vitest';
import {
  acceptInvite,
  createInvite,
  createSession,
  getInvite,
  listTeam,
  login,
  reportOtherTeam,
  SESSION_COOKIE,
  type TeamUser,
} from './auth';
import { completeOAuthSignIn } from './oauth-signin';
import { hashPassword } from './password';
import { type Sql } from './sql';
import { beforeEach, it, ownerSql } from '~/lib/.server/team/org.test-helper';
import { action, loader } from '~/routes/invite.$token';

/*
 * Inviting someone whose email already has an account in another team (one team per
 * account). Runs only with TEST_DATABASE_URL pointing at a throwaway database; its
 * tables are emptied first.
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url };
const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);
const meta = { ip: '10.2.0.1', userAgent: 'test' };
const PASSWORD = 'a-long-password-1';
const OTHER_ORG = 'invite-other';
const TAKEN = 'taken@example.com';
const FREE = 'free@example.com';

describe.skipIf(!url)('inviting someone who already has an account (Postgres)', () => {
  let owner: TeamUser;
  let taken: TeamUser;
  let link: string;

  beforeEach(async () => {
    const hash = await hashPassword(PASSWORD);

    await run(async (sql) => {
      await sql`truncate team_users, team_invites, team_identities, team_audit, team_login_attempts, team_sessions cascade`;
      await sql`
        insert into organizations (id, slug, name) values (${OTHER_ORG}, ${OTHER_ORG}, 'Their own team')
        on conflict (id) do nothing`;

      const [me] = await sql<{ id: string }[]>`
        insert into team_users (email, name, password_hash, role)
        values ('owner@example.com', 'Owner', ${hash}, 'owner') returning id`;
      const [them] = await sql<{ id: string }[]>`
        insert into team_users (org_id, email, name, password_hash, role)
        values (${OTHER_ORG}, ${TAKEN}, 'Taken', ${hash}, 'owner') returning id`;

      owner = { id: me.id, email: 'owner@example.com', name: 'Owner', role: 'owner' };
      taken = { id: them.id, email: TAKEN, name: 'Taken', role: 'owner', orgId: OTHER_ORG };
    });

    link = await invite(TAKEN);
  });

  async function invite(email: string) {
    const created = await createInvite(env, owner, email, 'member', meta);

    if (!created.ok) {
      throw new Error(created.error);
    }

    return created.token;
  }

  const account = () =>
    run((sql) => sql`select org_id, role, password_hash, disabled from team_users where email = ${TAKEN}`);

  const args = (token: string, session?: string, form?: Record<string, string>) =>
    ({
      request: new Request(`http://localhost/invite/${token}`, {
        headers: session ? { Cookie: `${SESSION_COOKIE}=${session}` } : {},
        ...(form ? { method: 'POST', body: new URLSearchParams(form) } : {}),
      }),
      params: { token },
      context: { cloudflare: { env }, teamUser: null },
    }) as unknown as LoaderFunctionArgs & ActionFunctionArgs;

  type Page = { invite: object | null; viewer: { match: string; canTell: boolean; teamName: string } | null };

  const page = async (token: string, session?: string) => (await loader(args(token, session))) as unknown as Page;
  const sessionFor = (user: TeamUser) => run((sql) => createSession(sql, user.id, meta));

  it('tells the inviter nothing about accounts in other teams', async () => {
    const free = await invite(FREE);
    const { invites } = await listTeam(env);

    expect(invites.map(({ email, other_team: other }) => ({ email, other }))).toEqual([
      { email: FREE, other: false },
      { email: TAKEN, other: false },
    ]);

    // Opened signed out, the two links show the same page.
    const [one, two] = [await page(link), await page(free)];
    expect(one.viewer).toBeNull();
    expect({ ...one, token: null, invite: { ...one.invite, email: '' } }).toEqual({
      ...two,
      token: null,
      invite: { ...two.invite, email: '' },
    });
  });

  it('says plainly when the person is, or was, on this team', async () => {
    await run(
      (sql) => sql`
      insert into team_users (email, name, password_hash, role, disabled)
      values ('now@example.com', 'Now', 'x', 'member', false), ('before@example.com', 'Before', 'x', 'member', true)`,
    );

    expect(await createInvite(env, owner, 'now@example.com', 'member')).toMatchObject({
      error: expect.stringMatching(/already on your team/),
    });
    expect(await createInvite(env, owner, 'Before@example.com', 'member')).toMatchObject({
      error: expect.stringMatching(/Restore access/),
    });
  });

  it('never moves or changes the account, and the invite stays unused', async () => {
    const before = await account();

    expect((await acceptInvite(env, link, 'Someone', 'another-password-1', meta)).ok).toBe(false);
    expect(
      await completeOAuthSignIn(env, { provider: 'google', subject: 'g', email: TAKEN, name: 'T' }, link, meta),
    ).toMatchObject({
      ok: true,
      joined: null,
      inviteWaiting: true,
    });

    expect(await account()).toEqual(before);
    expect((await login(env, TAKEN, PASSWORD, meta)).ok).toBe(true);
    expect(await getInvite(env, link)).toMatchObject({ email: TAKEN, org_name: 'Test team' });
  });

  it('explains it to the signed-in person, who can let the team know', async () => {
    const session = await sessionFor(taken);
    expect((await page(link, session)).viewer).toEqual({
      email: TAKEN,
      teamName: 'Their own team',
      match: 'other-team',
      canTell: true,
    });

    expect(await action(args(link, session, { intent: 'tell-team' }))).toEqual({ told: true });

    const { invites } = await listTeam(env);
    expect(invites).toMatchObject([{ email: TAKEN, other_team: true }]);
    expect((await account())[0]).toMatchObject({ org_id: OTHER_ORG, role: 'owner', disabled: false });
  });

  it('takes that note only from the invited address, confirmed', async () => {
    // The inviter holding the link, nobody at all, and an unconfirmed account.
    expect((await page(link, await sessionFor(owner))).viewer).toMatchObject({ match: 'other-person' });
    expect(await reportOtherTeam(env, link, owner)).toBe(false);
    expect(await action(args(link, undefined, { intent: 'tell-team' }))).toHaveProperty('error');
    expect(await reportOtherTeam(env, await invite(FREE), taken)).toBe(false);

    await run((sql) => sql`update team_users set email_unverified = true where id = ${taken.id}`);
    expect((await page(link, await sessionFor(taken))).viewer).toMatchObject({ match: 'other-team', canTell: false });
    expect(await reportOtherTeam(env, link, taken)).toBe(false);

    expect((await listTeam(env)).invites.some((row) => row.other_team)).toBe(false);
  });

  it('a different address of theirs joins as a separate account', async () => {
    const joined = await acceptInvite(env, await invite(FREE), 'Taken Too', 'another-password-1', meta);

    expect(joined).toMatchObject({ ok: true, user: { email: FREE, orgId: 'default' } });
    expect((await account())[0].org_id).toBe(OTHER_ORG);
  });
});

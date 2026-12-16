import { describe, expect } from 'vitest';
import {
  createInvite,
  getInvite,
  getUserForToken,
  login,
  redeemPasswordReset,
  updateMember,
  type TeamUser,
} from './auth';
import { issueSelfServiceReset } from './forgot-password';
import type { ProviderIdentity } from './oauth';
import { completeOAuthSignIn, disconnectIdentity, listSignInMethods } from './oauth-signin';
import { hashPassword } from './password';
import { type Sql } from './sql';
import { beforeEach, it, ownerSql } from '~/lib/.server/team/org.test-helper';

/*
 * "Continue with Google / GitHub" against a real database: team_identities,
 * who may sign in, invitation acceptance, and disconnecting.
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database; its tables are emptied first.
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url, GITHUB_OAUTH_CLIENT_ID: 'id', GITHUB_OAUTH_CLIENT_SECRET: 'secret' };
const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);

let ipCounter = 0;

const meta = () => ({ ip: `10.0.0.${++ipCounter % 250}`, userAgent: 'test' });
const PASSWORD = 'owner-password-123';

const google = (email: string, subject = `g-${email}`): ProviderIdentity => ({
  provider: 'google',
  subject,
  email,
  name: 'From Google',
});

describe.skipIf(!url)('sign-in with Google / GitHub (Postgres)', () => {
  let owner: TeamUser;

  beforeEach(async () => {
    const hash = await hashPassword(PASSWORD);

    await run(async (sql) => {
      await sql`truncate team_users, team_invites, team_identities, team_audit, team_login_attempts, team_sessions,
        team_password_resets, email_outbox cascade`;

      const [row] = await sql<{ id: string }[]>`
        insert into team_users (email, name, password_hash, role)
        values ('owner@example.com', 'Owner', ${hash}, 'owner') returning id`;
      owner = { id: row.id, email: 'owner@example.com', name: 'Owner', role: 'owner' };
    });
  });

  const identities = () =>
    run(
      (sql) => sql<{ provider: string; subject: string; email: string; user_id: string }[]>`
      select provider, subject, email, user_id from team_identities order by created_at`,
    );

  it('signs in an existing person by verified email and links the provider account', async () => {
    const result = await completeOAuthSignIn(env, google('owner@example.com', 'g-1'), null, meta());

    expect(result).toMatchObject({ ok: true, joined: null });
    expect(await identities()).toEqual([
      { provider: 'google', subject: 'g-1', email: 'owner@example.com', user_id: owner.id },
    ]);

    const user = await run((sql) => getUserForToken(sql, result.ok ? result.sessionToken : ''));
    expect(user?.id).toBe(owner.id);

    const actions = await run((sql) => sql<{ action: string }[]>`select action from team_audit order by id`);
    expect(actions.map((row) => row.action)).toEqual(['identity.link', 'login.oauth']);
  });

  it('once linked, matches by provider + subject even when the provider email changes', async () => {
    await completeOAuthSignIn(env, google('owner@example.com', 'g-1'), null, meta());

    const again = await completeOAuthSignIn(env, google('renamed@example.com', 'g-1'), null, meta());

    expect(again.ok).toBe(true);
    expect((await identities())[0]).toMatchObject({ subject: 'g-1', email: 'renamed@example.com', user_id: owner.id });
  });

  it('refuses anyone without an account or invitation, and creates nothing', async () => {
    const result = await completeOAuthSignIn(env, google('stranger@example.test'), null, meta());

    expect(result).toEqual({
      ok: false,
      reason: 'no-account',
      error: 'No Devr account for stranger@example.test. Ask your team owner for an invitation.',
    });

    const [{ count }] = await run((sql) => sql<{ count: number }[]>`select count(*)::int as count from team_users`);
    expect(count).toBe(1);
    expect(await identities()).toEqual([]);
  });

  it('refuses disabled people', async () => {
    const [member] = await run(
      (sql) => sql<{ id: string }[]>`
        insert into team_users (email, name, password_hash, role)
        values ('member@example.com', 'M', 'x', 'member') returning id`,
    );
    expect(await updateMember(env, owner, member.id, { disabled: true })).toBeNull();

    const result = await completeOAuthSignIn(env, google('member@example.com'), null, meta());

    expect(result).toMatchObject({ ok: false, reason: 'disabled' });
    expect(await identities()).toEqual([]);
  });

  it('creates the account from a pending invitation, with its role and no password', async () => {
    const invite = await createInvite(env, owner, 'new@example.com', 'admin');
    expect(invite.ok).toBe(true);

    const result = await completeOAuthSignIn(env, google('new@example.com', 'g-new'), null, meta());

    expect(result).toMatchObject({ ok: true, joined: { email: 'new@example.com', name: 'From Google' } });

    const [user] = await run(
      (sql) => sql<{ id: string; role: string; password_hash: string }[]>`
        select id, role, password_hash from team_users where email = 'new@example.com'`,
    );
    expect(user.role).toBe('admin');

    const [used] = await run(
      (sql) => sql<{ used_by: string }[]>`select used_by from team_invites where email = 'new@example.com'`,
    );
    expect(used.used_by).toBe(user.id);
    expect((await identities())[0]).toMatchObject({ subject: 'g-new', user_id: user.id });

    // No password: the email + password form never lets them in...
    expect((await login(env, 'new@example.com', user.password_hash, meta())).ok).toBe(false);

    // ...until they set one through "Forgot password?".
    const methods = await run((sql) => listSignInMethods(sql, env, user.id));
    expect(methods).toMatchObject({ hasPassword: false, available: ['github'] });

    // No mail settings in this env: the link is made and the email is skipped.
    const mail = { env };
    expect(await issueSelfServiceReset(mail, 'new@example.com', meta(), 'https://devr.example.com')).toBe('sent');

    const [reset] = await run(
      (sql) => sql<{ token_hash: string }[]>`select token_hash from team_password_resets where user_id = ${user.id}`,
    );
    expect(reset).toBeTruthy();
  });

  it('a password set by reset works for someone who joined with a provider', async () => {
    await createInvite(env, owner, 'reset@example.com', 'member');
    await completeOAuthSignIn(env, google('reset@example.com'), null, meta());

    const token = 'reset-token-abcdefghijklmnopqrstuvwxyz0123456';

    const [user] = await run(
      (sql) => sql<{ id: string }[]>`select id from team_users where email = 'reset@example.com'`,
    );
    await run(async (sql) => {
      const { sha256Hex } = await import('./password');
      await sql`
        insert into team_password_resets (token_hash, user_id, expires_at)
        values (${await sha256Hex(token)}, ${user.id}, now() + interval '1 hour')`;
    });

    expect((await redeemPasswordReset(env, token, 'a-brand-new-password', meta())).ok).toBe(true);
    expect((await login(env, 'reset@example.com', 'a-brand-new-password', meta())).ok).toBe(true);
  });

  it('from the invitation link: accepted only with the invited email (case-insensitive)', async () => {
    const invite = await createInvite(env, owner, 'invited@example.com', 'member');
    const token = invite.ok ? invite.token : '';

    const wrong = await completeOAuthSignIn(env, google('someone@example.test'), token, meta());
    expect(wrong).toMatchObject({ ok: false, reason: 'invite-mismatch' });
    expect(wrong.ok === false && wrong.error).toMatch(/invited@example.com/);

    const right = await completeOAuthSignIn(env, google('invited@example.com'), token, meta());
    expect(right).toMatchObject({ ok: true, joined: { email: 'invited@example.com' } });

    // The link is used up now.
    const reused = await completeOAuthSignIn(env, google('late@example.test'), token, meta());
    expect(reused).toMatchObject({ ok: false, reason: 'invite-invalid' });
  });

  it('counts refusals toward the sign-in throttle', async () => {
    const ip = { ip: '192.0.2.77', userAgent: 'test' };

    for (let i = 0; i < 5; i++) {
      await completeOAuthSignIn(env, google('stranger@example.test'), null, ip);
    }

    expect(await completeOAuthSignIn(env, google('stranger@example.test'), null, ip)).toMatchObject({
      ok: false,
      reason: 'throttled',
    });
  });

  it('disconnects a method only while another way to sign in remains', async () => {
    await completeOAuthSignIn(env, google('owner@example.com', 'g-owner'), null, meta());

    // The owner has a password, so the link can go.
    expect(await run((sql) => disconnectIdentity(sql, owner, { provider: 'google', subject: 'g-owner' }))).toBeNull();
    expect(await identities()).toEqual([]);

    // Someone who joined with Google has no password: their only method stays.
    await createInvite(env, owner, 'only@example.com', 'member');
    await completeOAuthSignIn(env, google('only@example.com', 'g-only'), null, meta());

    const [row] = await run((sql) => sql<{ id: string }[]>`select id from team_users where email = 'only@example.com'`);
    const only: TeamUser = { id: row.id, email: 'only@example.com', name: 'x', role: 'member' };

    expect(await run((sql) => disconnectIdentity(sql, only, { provider: 'google', subject: 'g-only' }))).toMatch(
      /only way to sign in/,
    );

    // With a second linked account, one of them can go.
    await completeOAuthSignIn(
      env,
      { provider: 'github', subject: '77', email: 'only@example.com', name: '' },
      null,
      meta(),
    );
    expect(await run((sql) => disconnectIdentity(sql, only, { provider: 'google', subject: 'g-only' }))).toBeNull();

    // Nobody can remove someone else's link.
    expect(await run((sql) => disconnectIdentity(sql, owner, { provider: 'github', subject: '77' }))).toBe(
      'Unknown sign-in method.',
    );
  });

  describe('an account whose email was never confirmed', () => {
    const unconfirm = () => run((sql) => sql`update team_users set email_unverified = true where id = ${owner.id}`);

    it('is handed to the verified owner of the address, shutting out whoever made it', async () => {
      await unconfirm();

      const squatter = await login(env, 'owner@example.com', PASSWORD, meta());
      const invite = await createInvite(env, owner, 'accomplice@example.com', 'admin');
      expect(squatter.ok && invite.ok).toBe(true);
      await run(
        (sql) => sql`
          insert into team_identities (provider, subject, user_id, email)
          values ('github', 'squatter', ${owner.id}, 'squatter@example.com')`,
      );

      const result = await completeOAuthSignIn(env, google('owner@example.com', 'g-real'), null, meta());
      expect(result.ok).toBe(true);

      expect(await run((sql) => getUserForToken(sql, squatter.ok ? squatter.token : ''))).toBeNull();
      expect((await login(env, 'owner@example.com', PASSWORD, meta())).ok).toBe(false);
      expect(await getInvite(env, invite.ok ? invite.token : '')).toBeNull();
      expect((await identities()).map((row) => row.subject)).toEqual(['g-real']);

      const [me] = await run(
        (sql) => sql<{ email_unverified: boolean }[]>`select email_unverified from team_users where id = ${owner.id}`,
      );
      expect(me.email_unverified).toBe(false);
      expect((await run((sql) => getUserForToken(sql, result.ok ? result.sessionToken : '')))?.id).toBe(owner.id);
    });

    it('is refused, and left alone, when other people are in its organization', async () => {
      await unconfirm();
      await run(
        (sql) => sql`
          insert into team_users (email, name, password_hash, role) values ('mate@example.com', 'Mate', 'x', 'member')`,
      );

      const result = await completeOAuthSignIn(env, google('owner@example.com'), null, meta());

      expect(result).toMatchObject({ ok: false, reason: 'unverified-account' });
      expect(await identities()).toEqual([]);
      expect((await login(env, 'owner@example.com', PASSWORD, meta())).ok).toBe(true);
    });
  });
});

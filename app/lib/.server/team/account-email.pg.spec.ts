import { describe, expect, vi } from 'vitest';
import { getUserForToken, login, type TeamUser } from './auth';
import { RESET_REQUEST_LIMITS } from './forgot-password';
import { hashPassword, sha256Hex } from './password';
import { type Sql } from './sql';
import { fakeSmtp, type FakeMessage } from '~/lib/.server/email/fake-smtp';
import { beforeAll, beforeEach, it, ownerSql } from '~/lib/.server/team/org.test-helper';
import { action as securityAction } from '~/routes/api.account.security';
import { action as forgotAction } from '~/routes/forgot';
import { action as inviteAction } from '~/routes/invite.$token';
import { action as resetAction, loader as resetLoader } from '~/routes/reset.$token';
import { action as teamAction } from '~/routes/team';

/*
 * Every account email, through the real routes, the real outbox and the real
 * SMTP client talking to an in-process fake server: the team invite (the link
 * is still shown), the welcome, "Forgot password?" (single use, 30 minutes,
 * no account enumeration, rate limits, every session signed out), the
 * "password changed" notice, and the notices when an admin removes someone
 * or changes their role. Runs only with TEST_DATABASE_URL; this file only
 * touches its own people.
 */

const smtp = vi.hoisted(() => ({
  server: null as ReturnType<typeof import('~/lib/.server/email/fake-smtp').fakeSmtp> | null,
}));

vi.mock('~/lib/.server/email/socket', () => ({
  workerdConnect: (options: never) => smtp.server!.connect(options),
}));

const url = process.env.TEST_DATABASE_URL;
const RUN = Math.random().toString(36).slice(2, 8);
const address = (name: string) => `${name}-${RUN}@example.test`;
const PASSWORD = 'first-password-123';
const ORIGIN = 'https://studio.example.com';

const env = {
  DATABASE_URL: url,
  TEAM_SECRET_KEY: 's'.repeat(64),
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '2525',
  SMTP_TLS: 'none',
  MAIL_FROM: 'Devr <noreply@example.com>',
  PUBLIC_HOST: 'studio.example.com',
};

const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);

let work: Promise<unknown>[] = [];
let ipCounter = 0;

function context(teamUser: TeamUser | null = null) {
  return {
    cloudflare: { env, ctx: { waitUntil: (promise: Promise<unknown>) => work.push(promise) } },
    teamUser,
  };
}

/** Lets the work the route left for after its answer (the email) finish. */
async function settle() {
  while (work.length) {
    const pending = work;
    work = [];
    await Promise.all(pending);
  }
}

function post(path: string, form: Record<string, string>, ip = `203.0.113.${++ipCounter % 250}`) {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'X-Real-IP': ip, 'X-Forwarded-Host': 'evil.example.net' },
    body: new URLSearchParams(form),
  });
}

/** The plain-text part of a received message, quoted-printable undone. */
function plainText(message: FakeMessage): string {
  const part = message.data.split('Content-Type: text/plain; charset=UTF-8')[1].split('\r\n--')[0];
  const body = part.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/=\r\n/g, '');

  return new TextDecoder().decode(
    Uint8Array.from(
      body.replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
      (char) => char.charCodeAt(0),
    ),
  );
}

function subjectOf(message: FakeMessage): string {
  const raw = /\r\nSubject: ((?:.*)(?:\r\n .*)*)\r\n/.exec(message.data)?.[1] ?? '';

  return raw
    .split('\r\n ')
    .map((word) => {
      const encoded = /^=\?UTF-8\?B\?(.*)\?=$/.exec(word);
      return encoded ? new TextDecoder().decode(Uint8Array.from(atob(encoded[1]), (char) => char.charCodeAt(0))) : word;
    })
    .join('');
}

const sentTo = (to: string) =>
  smtp.server!.sessions.flatMap((session) => session.messages).filter((m) => m.to.includes(to));

async function createUser(name: string, role: 'admin' | 'member' = 'member', disabled = false): Promise<TeamUser> {
  const email = address(name);
  const hash = await hashPassword(PASSWORD);

  return run(async (sql) => {
    const [row] = await sql<{ id: string }[]>`
      insert into team_users (email, name, password_hash, role, disabled)
      values (${email}, ${name}, ${hash}, ${role}, ${disabled}) returning id::text as id`;
    return { id: row.id, email, name, role };
  });
}

describe.skipIf(!url)('account email (Postgres)', () => {
  let admin: TeamUser;

  beforeAll(async () => {
    admin = await createUser('ada', 'admin');
  });

  beforeEach(() => {
    smtp.server = fakeSmtp();
    work = [];
  });

  it('emails a team invite and still shows the link to copy', async () => {
    const invitee = address('newcomer');

    const result = await teamAction({
      request: post('/team', { intent: 'invite', email: invitee, role: 'member' }),
      context: context(admin),
      params: {},
    } as never);
    await settle();

    expect(result).toMatchObject({ inviteEmail: invitee, inviteEmailed: true });
    expect(result.inviteLink).toMatch(/\/invite\/[\w-]{40,}$/);

    const [message] = sentTo(invitee);
    expect(subjectOf(message)).toBe('ada invited you to Devr');
    expect(plainText(message)).toContain(`${ORIGIN}/invite/${result.inviteLink!.split('/invite/')[1]}`);

    // Joining sends the welcome.
    const token = result.inviteLink!.split('/invite/')[1];

    const joined = await inviteAction({
      request: post(`/invite/${token}`, { name: 'Nia Newcomer', password: 'newcomer-password-1' }),
      context: context(),
      params: { token },
    } as never);
    await settle();

    expect((joined as Response).status).toBe(302);
    expect(sentTo(invitee).map(subjectOf)).toEqual(['ada invited you to Devr', 'Welcome to Devr']);
    expect(plainText(sentTo(invitee)[1])).toContain('Welcome, Nia');
  });

  describe('forgot password', () => {
    let person: TeamUser;

    beforeAll(async () => {
      person = await createUser('forgetful');
    });

    const ask = (email: string, ip?: string) =>
      forgotAction({ request: post('/forgot', { email }, ip), context: context(), params: {} } as never);

    const linkFrom = (to: string) => {
      const text = plainText(sentTo(to).at(-1)!);
      return /https:\/\/studio\.example\.com\/reset\/([\w-]+)/.exec(text);
    };

    it('emails a single-use 30-minute link, stores only its hash, and signs out every session', async () => {
      const first = await login(env, person.email, PASSWORD, { ip: '198.51.100.1', userAgent: 'test' });
      const second = await login(env, person.email, PASSWORD, { ip: '198.51.100.2', userAgent: 'test' });
      expect(first.ok && second.ok).toBe(true);

      const answer = await ask(person.email);
      await settle();
      expect(answer).toMatchObject({ sent: true, error: null });

      // The link uses PUBLIC_HOST, never the request's X-Forwarded-Host.
      const match = linkFrom(person.email);
      expect(match).not.toBeNull();
      expect(plainText(sentTo(person.email)[0])).not.toContain('evil.example.net');

      const token = match![1];

      const stored = await run(
        (sql) => sql<{ token_hash: string; minutes: number; self_service: boolean }[]>`
          select token_hash, round(extract(epoch from (expires_at - now())) / 60)::int as minutes, self_service
          from team_password_resets r join team_users u on u.id = r.user_id
          where u.email = ${person.email} and r.used_at is null`,
      );
      expect(stored).toEqual([{ token_hash: await sha256Hex(token), minutes: 30, self_service: true }]);

      const outbox = await run(
        (sql) => sql`select body_html, body_text from email_outbox where to_address = ${person.email}`,
      );
      expect(JSON.stringify(outbox)).not.toContain(token);

      const page = await resetLoader({ params: { token }, context: context(), request: new Request(ORIGIN) } as never);
      expect(page).toMatchObject({ email: person.email });

      const done = (await resetAction({
        request: post(`/reset/${token}`, { password: 'second-password-456' }),
        context: context(),
        params: { token },
      } as never)) as Response;
      await settle();

      expect(done.status).toBe(302);
      expect(done.headers.get('Set-Cookie')).toMatch(/devr_session=/);

      // Every earlier session is gone; the new password works and the old one doesn't.
      await run(async (sql) => {
        expect(await getUserForToken(sql, (first as { token: string }).token)).toBeNull();
        expect(await getUserForToken(sql, (second as { token: string }).token)).toBeNull();
      });
      expect((await login(env, person.email, 'second-password-456', { ip: '198.51.100.3', userAgent: 't' })).ok).toBe(
        true,
      );
      expect((await login(env, person.email, PASSWORD, { ip: '198.51.100.3', userAgent: 't' })).ok).toBe(false);

      // "Your password was changed" follows.
      expect(sentTo(person.email).map(subjectOf)).toEqual([
        'Reset your Devr password',
        'Your Devr password was changed',
      ]);

      // Single use.
      const again = await resetAction({
        request: post(`/reset/${token}`, { password: 'third-password-789' }),
        context: context(),
        params: { token },
      } as never);
      expect(again).toMatchObject({ error: expect.stringMatching(/no longer valid/) });
    });

    it('answers the same for an unknown or disabled address, and sends nothing', async () => {
      const disabled = await createUser('gone', 'member', true);
      const known = await ask(person.email);
      const unknown = await ask(address('nobody'));
      const off = await ask(disabled.email);
      await settle();

      expect(unknown).toEqual({ ...(known as object), email: address('nobody') });
      expect(off).toEqual({ ...(known as object), email: disabled.email });
      expect(sentTo(address('nobody'))).toHaveLength(0);
      expect(sentTo(disabled.email)).toHaveLength(0);

      const audit = await run(
        (sql) => sql<{ detail: unknown }[]>`
          select detail from team_audit where action = 'reset.request' and actor_email = ${address('nobody')}`,
      );

      // An address with no account belongs to no organization, so no organization's log keeps it.
      expect(audit).toEqual([]);
    });

    it('expires links after 30 minutes', async () => {
      const someone = await createUser('slow');
      await ask(someone.email);
      await settle();

      const token = linkFrom(someone.email)![1];
      await run(
        async (sql) =>
          sql`update team_password_resets set expires_at = now() - interval '1 second' where token_hash = ${await sha256Hex(token)}`,
      );

      expect(
        await resetLoader({ params: { token }, context: context(), request: new Request(ORIGIN) } as never),
      ).toMatchObject({
        email: null,
      });
      expect(
        await resetAction({
          request: post(`/reset/${token}`, { password: 'another-password-1' }),
          context: context(),
          params: { token },
        } as never),
      ).toMatchObject({ error: expect.stringMatching(/no longer valid/) });
    });

    it('limits requests per address and per IP, the same for unknown addresses', async () => {
      const target = address('limited');

      for (let index = 0; index < RESET_REQUEST_LIMITS.perEmail; index++) {
        expect(await ask(target)).toMatchObject({ sent: true });
      }

      const blocked = await ask(target);
      expect((blocked as { init: { status: number } }).init.status).toBe(429);

      const ip = `192.0.2.${Math.floor(Math.random() * 200) + 1}`;

      for (let index = 0; index < RESET_REQUEST_LIMITS.perIp; index++) {
        expect(await ask(address(`ip${index}`), ip)).toMatchObject({ sent: true });
      }

      expect(((await ask(address('ip-last'), ip)) as { init: { status: number } }).init.status).toBe(429);
      await settle();
    });

    it('keeps an admin-made reset link working', async () => {
      const someone = await createUser('helped');

      const made = await teamAction({
        request: post('/team', { intent: 'reset-password', memberId: someone.id }),
        context: context(admin),
        params: {},
      } as never);

      const adminToken = made.resetLink!.split('/reset/')[1];

      // Asking for a link yourself doesn't cancel the admin's.
      await ask(someone.email);
      await settle();

      expect(
        await resetLoader({ params: { token: adminToken }, context: context(), request: new Request(ORIGIN) } as never),
      ).toMatchObject({ email: someone.email });

      const done = (await resetAction({
        request: post(`/reset/${adminToken}`, { password: 'admin-made-password-1' }),
        context: context(),
        params: { token: adminToken },
      } as never)) as Response;
      expect(done.status).toBe(302);

      // Using one link retires the other.
      const selfToken = linkFrom(someone.email)![1];
      expect(
        await resetLoader({ params: { token: selfToken }, context: context(), request: new Request(ORIGIN) } as never),
      ).toMatchObject({ email: null });
    });
  });

  it('sends a notice when you change your own password', async () => {
    const someone = await createUser('changer');

    // Changing your own password lives in Settings → Account (POST /api/account/security).
    const response = (await securityAction({
      request: new Request(`${ORIGIN}/api/account/security`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          intent: 'change-password',
          currentPassword: PASSWORD,
          newPassword: 'changed-password-9',
        }),
      }),
      context: context(someone),
      params: {},
    } as never)) as Response;

    const result = await response.json();
    await settle();

    expect(result).toMatchObject({ notice: expect.stringMatching(/Password changed/) });
    expect(sentTo(someone.email).map(subjectOf)).toEqual(['Your Devr password was changed']);
    expect(plainText(sentTo(someone.email)[0])).toContain(`${ORIGIN}/forgot`);
  });

  it('tells a member when an admin removes their access or changes their role', async () => {
    const someone = await createUser('moved');

    await teamAction({
      request: post('/team', { intent: 'make-admin', memberId: someone.id }),
      context: context(admin),
      params: {},
    } as never);
    await teamAction({
      request: post('/team', { intent: 'disable', memberId: someone.id }),

      // They are an admin now, so only the owner can remove them.
      context: context({ ...admin, role: 'owner' }),
      params: {},
    } as never);
    await settle();

    const subjects = sentTo(someone.email).map(subjectOf);
    expect(subjects).toHaveLength(2);
    expect(subjects[0]).toMatch(/admin/i);
    expect(subjects[1]).toMatch(/removed|access/i);
    expect(plainText(sentTo(someone.email)[0])).toContain('made you an admin');
  });
});

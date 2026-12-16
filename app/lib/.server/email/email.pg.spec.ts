import { describe, expect, vi } from 'vitest';
import {
  BACKOFF_MINUTES,
  backoffMinutes,
  deliverQueued,
  enqueueEmail,
  MAX_ATTEMPTS,
  recentOutbox,
  sweepDue,
} from './outbox';
import { getPreferences, savePreferences, unsubscribeToken, verifyUnsubscribeToken } from './preferences';
import { createTransport, type Transport } from './transport';
import { kickOutbox, notifyPerson, resetOutboxSweep, sendEmail, type MailContext } from './index';
import { fakeSmtp } from '~/lib/.server/email/fake-smtp';
import { afterEach, beforeAll, it, ownerSql } from '~/lib/.server/team/org.test-helper';
import { hashPassword } from '~/lib/.server/team/password';
import type { Sql } from '~/lib/.server/team/sql';
import { action as unsubscribeAction, loader as unsubscribeLoader } from '~/routes/email.unsubscribe';

/*
 * The outbox, preferences and unsubscribe links against a real database, with
 * the real SMTP client talking to an in-process fake server (the workerd
 * socket is swapped for it). Runs only with TEST_DATABASE_URL; rows are
 * scoped to this file's own addresses so other database tests are untouched.
 */

const smtp = vi.hoisted(() => ({
  server: null as ReturnType<typeof import('~/lib/.server/email/fake-smtp').fakeSmtp> | null,
}));

vi.mock('./socket', () => ({
  workerdConnect: (options: never) => {
    if (!smtp.server) {
      throw new Error('no fake server');
    }

    return smtp.server.connect(options);
  },
}));

const url = process.env.TEST_DATABASE_URL;
const RUN = Math.random().toString(36).slice(2, 8);
const address = (name: string) => `${name}-${RUN}@example.test`;

const env = {
  DATABASE_URL: url,
  TEAM_SECRET_KEY: 'k'.repeat(64),
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '2525',
  SMTP_TLS: 'none',
  MAIL_FROM: 'Devr <noreply@example.com>',
};

const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);

const mail = (overrides: Partial<MailContext> = {}): MailContext => ({ env, ...overrides });

async function row(dedupeKey: string) {
  const [found] = await run(
    (sql) => sql<
      {
        id: string;
        status: string;
        attempts: number;
        body_html: string;
        body_text: string;
        sealed: boolean;
        last_error: string | null;
        headers: Record<string, string> | null;
        to_address: string;
        due_in_minutes: number;
      }[]
    >`
      select id::text as id, status, attempts, body_html, body_text, sealed, last_error, headers, to_address,
        round(extract(epoch from (next_attempt_at - now())) / 60)::int as due_in_minutes
      from email_outbox where dedupe_key = ${dedupeKey}`,
  );

  return found;
}

const makeDue = (id: string) => run((sql) => sql`update email_outbox set next_attempt_at = now() where id = ${id}`);

function failing(detail = 'Could not connect to the mail server.', permanent = false): Transport {
  return { ...createTransport(env), send: async () => ({ ok: false, detail, permanent }) };
}

const message = (key: string, to = address('person')) => ({
  kind: 'test',
  to,
  subject: 'Hello',
  html: '<p>Reset: https://studio.example.com/reset/SECRET-TOKEN</p>',
  text: 'Reset: https://studio.example.com/reset/SECRET-TOKEN',
  dedupeKey: `${key}-${RUN}`,
});

describe.skipIf(!url)('email outbox (Postgres)', () => {
  let userId = '';

  beforeAll(async () => {
    const hash = await hashPassword('password-123456');

    userId = await run(async (sql) => {
      const [created] = await sql<{ id: string }[]>`
        insert into team_users (email, name, password_hash, role)
        values (${address('admin')}, 'Ada Admin', ${hash}, 'admin') returning id::text as id`;
      return created.id;
    });
  });

  afterEach(() => {
    smtp.server = null;
  });

  it('queues, delivers through SMTP and empties the body once sent', async () => {
    smtp.server = fakeSmtp();

    const result = await sendEmail(mail(), message('deliver'));

    expect(result.status).toBe('sent');
    expect(smtp.server.sessions[0].messages[0].to).toEqual([address('person')]);
    expect(smtp.server.sessions[0].messages[0].data).toContain('SECRET-TOKEN');

    const stored = await row(`deliver-${RUN}`);
    expect(stored).toMatchObject({ status: 'sent', attempts: 1, body_html: '', body_text: '', last_error: null });
  });

  it('seals bodies with TEAM_SECRET_KEY while they wait', async () => {
    const queued = await run((sql) => enqueueEmail(sql, env, message('sealed')));
    expect(queued.status).toBe('queued');

    const stored = await row(`sealed-${RUN}`);
    expect(stored.sealed).toBe(true);
    expect(stored.body_html).not.toContain('SECRET-TOKEN');
    expect(stored.body_html).toMatch(/^v1\./);
  });

  it('sends each dedupe key once (a webhook retry, a double click)', async () => {
    smtp.server = fakeSmtp();

    expect((await sendEmail(mail(), message('once'))).status).toBe('sent');
    expect((await sendEmail(mail(), message('once'))).status).toBe('duplicate');
    expect(smtp.server.sessions).toHaveLength(1);
  });

  it('retries with backoff, then gives up after the last attempt', async () => {
    const queued = await run((sql) => enqueueEmail(sql, env, message('retry')));
    const id = (queued as { id: string }).id;
    const transport = failing('550 <someone@example.org> said no');

    expect(await run((sql) => deliverQueued(sql, env, id, transport))).toBe('retry');

    let stored = await row(`retry-${RUN}`);
    expect(stored.status).toBe('queued');
    expect(stored.due_in_minutes).toBe(BACKOFF_MINUTES[0]);
    expect(stored.last_error).toBe('550 <s•••@example.org> said no');

    // Not due yet: nobody sends it early.
    expect(await run((sql) => deliverQueued(sql, env, id, transport))).toBe('skipped');

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      await makeDue(id);

      const result = await run((sql) => deliverQueued(sql, env, id, transport));
      stored = await row(`retry-${RUN}`);

      if (attempt < MAX_ATTEMPTS) {
        expect(result).toBe('retry');
        expect(stored.due_in_minutes).toBe(backoffMinutes(attempt));
      } else {
        expect(result).toBe('failed');
      }
    }

    expect(stored).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, body_html: '', body_text: '' });
  });

  it('gives up at once when retrying cannot help', async () => {
    const queued = (await run((sql) => enqueueEmail(sql, env, message('permanent')))) as { id: string };

    expect(await run((sql) => deliverQueued(sql, env, queued.id, failing('550 no such user', true)))).toBe('failed');
    expect((await row(`permanent-${RUN}`)).status).toBe('failed');
  });

  it('a later request retries what is due (the sweep), at most once a minute', async () => {
    const queued = (await run((sql) => enqueueEmail(sql, env, message('sweep')))) as { id: string };
    await run((sql) => deliverQueued(sql, env, queued.id, failing()));
    await makeDue(queued.id);

    smtp.server = fakeSmtp();
    resetOutboxSweep();

    const work: Promise<unknown>[] = [];
    const waitUntil = (promise: Promise<unknown>) => work.push(promise);

    expect(kickOutbox(env, waitUntil, 1_000_000)).toBe(true);
    expect(kickOutbox(env, waitUntil, 1_000_000 + 30_000)).toBe(false);
    await Promise.all(work);

    expect((await row(`sweep-${RUN}`)).status).toBe('sent');
    expect(kickOutbox({ ...env, SMTP_HOST: '' }, waitUntil, 9_000_000)).toBe(false);
  });

  it('does nothing and fails nothing when email is not configured', async () => {
    const result = await sendEmail({ env: { DATABASE_URL: url } }, message('off'));

    expect(result.status).toBe('not_configured');
    expect(await row(`off-${RUN}`)).toBeUndefined();
  });

  it('never throws, even when the database is unreachable', async () => {
    const result = await sendEmail(
      { env: { ...env, DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none' } },
      message('down'),
    );

    expect(result.status).toBe('failed');
  });

  it('lists the newest rows for admins with addresses masked', async () => {
    const rows = await run((sql) => recentOutbox(sql, 20));

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((item) => !item.to.includes(RUN) || /^[a-z]•••@example\.test$/.test(item.to))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('SECRET-TOKEN');
  });

  it('processes due rows in a sweep and counts the outcomes', async () => {
    const queued = (await run((sql) => enqueueEmail(sql, env, message('sweep-count')))) as { id: string };
    smtp.server = fakeSmtp();

    const counts = await run((sql) => sweepDue(sql, env, createTransport(env), 50));

    expect(counts.sent).toBeGreaterThanOrEqual(1);
    expect((await row(`sweep-count-${RUN}`)).status).toBe('sent');
    expect(queued.id).toBeTruthy();
  });

  describe('preferences and unsubscribe', () => {
    const optional = (key: string) => ({
      recipient: { id: userId, email: address('admin'), name: 'Ada' },
      kind: 'billing_plan_renewed',
      category: 'billing' as const,
      dedupeKey: `${key}-${RUN}`,
      baseUrl: 'https://studio.example.com',
      render: (links: { unsubscribeUrl: string | null; preferencesUrl: string | null }) => ({
        subject: 'Renewed',
        html: `<a href="${links.unsubscribeUrl}">Unsubscribe</a>`,
        text: `Unsubscribe: ${links.unsubscribeUrl}`,
      }),
    });

    it('adds List-Unsubscribe headers and a signed link to optional mail', async () => {
      smtp.server = fakeSmtp();

      const result = await notifyPerson(mail(), optional('optional'));
      expect(result.status).toBe('sent');

      const stored = await row(`optional-${RUN}`);
      expect(stored.headers?.['List-Unsubscribe']).toMatch(
        /^<https:\/\/studio\.example\.com\/email\/unsubscribe\?t=[0-9a-f-]{36}\.billing\.[\w-]+>$/,
      );
      expect(stored.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

      const sent = smtp.server.sessions[0].messages[0].data;
      expect(sent).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
    });

    it('verifies only untampered tokens', async () => {
      const token = await run((sql) => unsubscribeToken(sql, userId, 'billing'));

      expect(await run((sql) => verifyUnsubscribeToken(sql, token))).toEqual({ userId, category: 'billing' });
      expect(await run((sql) => verifyUnsubscribeToken(sql, token.replace('.billing.', '.product.')))).toBeNull();
      expect(await run((sql) => verifyUnsubscribeToken(sql, `${token.slice(0, -2)}xx`))).toBeNull();
      expect(await run((sql) => verifyUnsubscribeToken(sql, 'nope'))).toBeNull();
    });

    it('one-click unsubscribe (RFC 8058) turns billing alerts off, and later optional mail is skipped', async () => {
      const token = await run((sql) => unsubscribeToken(sql, userId, 'billing'));
      const context = { cloudflare: { env } };

      // Opening the link only asks; it changes nothing (mail scanners open links).
      const page = await unsubscribeLoader({
        request: new Request(`https://studio.example.com/email/unsubscribe?t=${encodeURIComponent(token)}`),
        context,
        params: {},
      } as never);
      expect(page).toMatchObject({ label: 'Billing alerts' });
      expect((await run((sql) => getPreferences(sql, userId))).billing).toBe(true);

      const response = await unsubscribeAction({
        request: new Request(`https://studio.example.com/email/unsubscribe?t=${encodeURIComponent(token)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
        }),
        context,
        params: {},
      } as never);
      expect(response).toMatchObject({ done: true, label: 'Billing alerts' });
      expect(await run((sql) => getPreferences(sql, userId))).toEqual({ billing: false, product: true });

      smtp.server = fakeSmtp();
      expect((await notifyPerson(mail(), optional('after-unsubscribe'))).status).toBe('opted_out');
      expect(smtp.server.sessions).toHaveLength(0);

      // Essential mail still arrives.
      expect(
        (
          await notifyPerson(mail(), {
            ...optional('essential'),
            category: 'essential',
            kind: 'billing_payment_failed',
          })
        ).status,
      ).toBe('sent');

      await run((sql) => savePreferences(sql, userId, { billing: true }));
    });

    it('refuses a forged unsubscribe', async () => {
      const response = await unsubscribeAction({
        request: new Request(`https://studio.example.com/email/unsubscribe?t=${userId}.billing.forged`, {
          method: 'POST',
          body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }),
        }),
        context: { cloudflare: { env } },
        params: {},
      } as never);

      expect((response as { init?: { status?: number } }).init?.status).toBe(400);
      expect((await run((sql) => getPreferences(sql, userId))).billing).toBe(true);
    });
  });
});

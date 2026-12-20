import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runInviteAction } from './app-invites';
import type { TeamUser } from './auth';
import type { Sql } from './sql';

const access = vi.hoisted(() => ({ value: 'owner' as string }));

const mailer = vi.hoisted(() => ({
  status: 'queued' as string,
  sent: [] as { kind: string; to: string; subject: string; html: string; text: string; dedupeKey: string }[],
}));

vi.mock('~/lib/.server/email', () => ({
  emailBaseUrl: () => 'https://studio.example.com',
  sendEmail: async (_mail: unknown, message: (typeof mailer.sent)[number]) => {
    mailer.sent.push(message);
    return { status: mailer.status };
  },
}));

const audits = vi.hoisted(() => [] as { action: string; target?: string | null }[]);

vi.mock('./store', () => ({ getProjectAccess: async () => access.value }));
vi.mock('./security', () => ({
  audit: async (_sql: unknown, entry: { action: string; target?: string | null }) => {
    audits.push(entry);
  },
}));
vi.mock('./app-admin', () => ({
  loadApp: async () => ({ id: 'app-1', slug: 'orders', name: 'orders', description: 'Orders', project_id: 'p1' }),
  loadConfig: async () => ({ roles: ['admin', 'staff'] }),
}));

const user = { id: 'u1', email: 'owner@example.com', name: 'Mona', role: 'member' } as TeamUser;

/** Answers the queries runInviteAction makes from a small in-memory table. */
function fakeSql({ existingUser, auditCount = 0 }: { existingUser?: { disabled: boolean }; auditCount?: number } = {}) {
  const invites: { id: string; email: string; token_hash: string; emailed: boolean }[] = [];

  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');

    if (text.includes('from team_audit')) {
      return [{ count: auditCount }];
    }

    if (text.includes('count(*)::int as count from app_invites')) {
      return [{ count: 0 }];
    }

    if (text.includes('from app_users')) {
      return existingUser ? [existingUser] : [];
    }

    if (text.includes('select id from app_invites')) {
      return [];
    }

    if (text.includes('insert into app_invites')) {
      const row = {
        id: `i${invites.length + 1}`,
        email: String(values[2]),
        token_hash: String(values[5]),
        emailed: false,
      };
      invites.push(row);

      return [{ id: row.id }];
    }

    if (text.includes('set emailed = true')) {
      invites.forEach((row) => {
        if (row.id === values[0]) {
          row.emailed = true;
        }
      });
      return [];
    }

    throw new Error(`Unexpected query: ${text}`);
  }) as unknown as Sql;

  return { sql, invites };
}

const options = { appAddress: 'https://apps.example/orders/', mail: null };
const mail = { env: { DATABASE_URL: 'postgres://example.test/db' } };

describe('inviting people to an app', () => {
  beforeEach(() => {
    access.value = 'owner';
    audits.length = 0;
    mailer.status = 'queued';
    mailer.sent.length = 0;
  });

  it('without an email key, returns a link to copy and stores only a hash', async () => {
    const { sql, invites } = fakeSql();

    const result = await runInviteAction(
      sql,
      user,
      'orders',
      'prod',
      { intent: 'invite', email: ' Sara@Example.com ', role: 'staff' },
      options,
    );

    expect(result.link).toMatch(/^https:\/\/apps\.example\/orders\/_api\/auth\/invite\?token=[\w-]{40,}$/);
    expect(result.linkFor).toBe('sara@example.com');
    expect(invites).toHaveLength(1);

    const token = new URL(result.link!).searchParams.get('token')!;
    expect(invites[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(invites[0].token_hash).not.toContain(token);
    expect(audits.map((entry) => entry.action)).toEqual(['app.invite']);
  });

  it('emails the link through Devr’s mailer when email is set up', async () => {
    const { sql, invites } = fakeSql();

    const result = await runInviteAction(
      sql,
      user,
      'orders',
      'prod',
      { intent: 'invite', email: 'sara@example.com', role: 'staff' },
      { ...options, mail },
    );

    expect(result).toEqual({ notice: 'Invite emailed to sara@example.com.' });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({
      kind: 'app_invite',
      to: 'sara@example.com',
      subject: 'Mona invited you to Orders',
    });
    expect(mailer.sent[0].text).toMatch(/_api\/auth\/invite\?token=/);
    expect(mailer.sent[0].dedupeKey).toBe(`app-invite:${invites[0].token_hash}`);
    expect(invites[0].emailed).toBe(true);
  });

  it('shows the link when email is not set up, or the email could not be queued', async () => {
    mailer.status = 'not_configured';

    const quiet = await runInviteAction(
      fakeSql().sql,
      user,
      'orders',
      'prod',
      { intent: 'invite', email: 'sara@example.com', role: 'staff' },
      { ...options, mail },
    );

    expect(quiet.link).toBeTruthy();
    expect(quiet.notice).toMatch(/Copy the link/);

    mailer.status = 'failed';

    const failed = await runInviteAction(
      fakeSql().sql,
      user,
      'orders',
      'prod',
      { intent: 'invite', email: 'sara@example.com', role: 'staff' },
      { ...options, mail },
    );

    expect(failed.link).toBeTruthy();
    expect(failed.notice).toMatch(/could not be sent/);
  });

  it('only the owner or an admin can invite', async () => {
    access.value = 'edit';

    await expect(
      runInviteAction(
        fakeSql().sql,
        user,
        'orders',
        'prod',
        { intent: 'invite', email: 'a@b.co', role: 'staff' },
        options,
      ),
    ).rejects.toThrow(/owner or an admin/);
  });

  it('checks the email, the role, people who already joined and the hourly limit', async () => {
    const run = (sql: Sql, form: Record<string, unknown>) =>
      runInviteAction(sql, user, 'orders', 'prod', form, options);

    await expect(run(fakeSql().sql, { intent: 'invite', email: 'nope', role: 'staff' })).rejects.toThrow(/valid email/);
    await expect(run(fakeSql().sql, { intent: 'invite', email: 'a@b.co', role: 'owner' })).rejects.toThrow(/roles/);
    await expect(
      run(fakeSql({ existingUser: { disabled: false } }).sql, { intent: 'invite', email: 'a@b.co', role: 'staff' }),
    ).rejects.toThrow(/already uses this app/);
    await expect(
      run(fakeSql({ auditCount: 30 }).sql, { intent: 'invite', email: 'a@b.co', role: 'staff' }),
    ).rejects.toThrow(/a lot of invites/);

    // A disabled user can be invited back.
    const back = await run(fakeSql({ existingUser: { disabled: true } }).sql, {
      intent: 'invite',
      email: 'a@b.co',
      role: 'staff',
    });
    expect(back.link).toBeTruthy();
  });

  it('needs the app address to build a link', async () => {
    await expect(
      runInviteAction(
        fakeSql().sql,
        user,
        'orders',
        'prod',
        { intent: 'invite', email: 'a@b.co', role: 'staff' },
        { ...options, appAddress: null },
      ),
    ).rejects.toThrow(/APP_HOST_URL/);
    await expect(
      runInviteAction(
        fakeSql().sql,
        user,
        'orders',
        'prod',
        { intent: 'invite', email: 'a@b.co', role: 'staff' },
        { ...options, appAddress: null, cloud: true },
      ),
    ).rejects.toThrow('Invites can’t be sent right now. Try again later.');
  });
});

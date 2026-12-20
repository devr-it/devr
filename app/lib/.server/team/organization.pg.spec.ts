import { describe, expect } from 'vitest';
import { budgetState, recordUsage, saveBudgets, savePersonLimits } from './ai-usage';
import { transferOwnership, updateMember, type TeamUser } from './auth';
import { hashPassword } from './password';
import { type Sql } from './sql';
import { usageAnalytics } from './usage-analytics';
import { beforeAll, it, ownerSql } from '~/lib/.server/team/org.test-helper';
import { checkBudgets } from '~/lib/team/ai-usage';
import { parseAnalyticsQuery } from '~/lib/team/usage-analytics';

/*
 * The organization's owner, per-person limits and usage analytics against a real database.
 * Runs only with TEST_DATABASE_URL pointing at a throwaway database; its tables are emptied first.
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url, TEAM_SECRET_KEY: 'a'.repeat(64) };
const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);
const meta = { ip: '127.0.0.1', userAgent: 'test' };
const PASSWORD = 'owner-password-123';

describe.skipIf(!url)('organization owner, limits and analytics (Postgres)', () => {
  const users: Record<'member' | 'admin' | 'owner', TeamUser> = {} as never;

  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD);

    await run(async (sql) => {
      await sql`truncate team_users, team_audit, ai_usage, ai_budgets, member_ai_limits cascade`;

      for (const role of ['owner', 'admin', 'member'] as const) {
        const [row] = await sql<{ id: string }[]>`
          insert into team_users (email, name, password_hash, role)
          values (${`${role}@example.com`}, ${role}, ${hash}, ${role}) returning id`;
        users[role] = { id: row.id, email: `${role}@example.com`, name: role, role };
      }
    });
  });

  it('allows only one owner', async () => {
    await expect(
      run(
        (sql) =>
          sql`insert into team_users (email, name, password_hash, role) values ('x@example.com', 'x', 'x', 'owner')`,
      ),
    ).rejects.toThrow();
  });

  it('never lets an admin demote or remove the owner', async () => {
    expect(await updateMember(env, users.admin, users.owner.id, { role: 'member' })).toMatch(/owner/);
    expect(await updateMember(env, users.admin, users.owner.id, { disabled: true })).toMatch(/owner/);
    expect(await updateMember(env, users.admin, users.member.id, { role: 'owner' })).toMatch(/Make owner/);
  });

  it('hands over ownership only from the owner, with their password', async () => {
    expect(await transferOwnership(env, users.admin, users.member.id, { password: PASSWORD }, meta)).toMatch(/Only/);
    expect(await transferOwnership(env, users.owner, users.member.id, { password: 'wrong-password' }, meta)).toMatch(
      /password/,
    );
    expect(await transferOwnership(env, users.owner, users.admin.id, { password: PASSWORD }, meta)).toBeNull();

    const roles = await run(
      (sql) => sql<{ email: string; role: string }[]>`select email, role from team_users order by email`,
    );
    expect(Object.fromEntries(roles.map((row) => [row.email, row.role]))).toEqual({
      'admin@example.com': 'owner',
      'member@example.com': 'member',
      'owner@example.com': 'admin',
    });
  });

  it('applies a person’s own limits over the organization’s, counting only the organization’s key', async () => {
    await run(async (sql) => {
      expect((await saveBudgets(sql, users.owner, { perPersonMonthlyUsd: '100', perBuildUsd: '6' }, meta)).ok).toBe(
        true,
      );
      expect((await savePersonLimits(sql, users.owner, users.member.id, { monthlyUsd: '2' }, meta)).ok).toBe(true);

      // $4 on Opus input: one million tokens, on the organization's key, plus the same on an own key.
      const call = {
        userId: users.member.id,
        project: null,
        provider: 'Anthropic',
        model: 'claude-opus-5-5',
        task: 'build',
        tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
      await recordUsage(sql, [call, { ...call, ownKey: true }]);

      const member = await budgetState(sql, users.member.id);
      expect(member.budgets.perPersonMonthlyUsd).toBe(2);
      expect(member.personMonthUsd).toBe(4);
      expect(checkBudgets(member.budgets, { buildUsd: 0, ...member })?.kind).toBe('person-monthly');

      const admin = await budgetState(sql, users.admin.id);
      expect(admin.budgets.perPersonMonthlyUsd).toBe(100);

      // Both boxes empty: back to the organization's limits.
      await savePersonLimits(sql, users.owner, users.member.id, { dailyUsd: '', monthlyUsd: '' }, meta);
      expect((await budgetState(sql, users.member.id)).budgets.perPersonMonthlyUsd).toBe(100);
    });
  });

  it('shows admins everyone and members only themselves', async () => {
    await run(async (sql) => {
      await recordUsage(sql, [
        {
          userId: users.admin.id,
          project: 'p1',
          provider: 'Anthropic',
          model: 'claude-sonnet-5-5',
          task: 'plan',
          tokens: { input: 500_000, output: 10_000, cacheRead: 400_000, cacheWrite: 0 },
        },
      ]);

      const query = parseAnalyticsQuery(new URLSearchParams('range=7d'));
      const forAdmin = await usageAnalytics(sql, { ...users.admin, role: 'owner' }, query);

      expect(forAdmin.scope).toBe('organization');
      expect(forAdmin.summary.totals.ownUsd).toBe(4);
      expect(forAdmin.summary.byPerson.map((entry) => entry.label).sort()).toEqual(['admin', 'member']);
      expect(forAdmin.summary.byTask.map((entry) => entry.key).sort()).toEqual(['build', 'plan']);
      expect(forAdmin.people?.find((person) => person.id === users.member.id)?.monthUsd).toBe(4);
      expect(forAdmin.summary.totals.cacheSavedUsd).toBeGreaterThan(0);

      const forMember = await usageAnalytics(sql, users.member, { ...query, person: users.admin.id });
      expect(forMember.scope).toBe('self');
      expect(forMember.people).toBeNull();
      expect(forMember.summary.byPerson.map((entry) => entry.label)).toEqual(['member']);

      const ownOnly = await usageAnalytics(sql, users.member, { ...query, source: 'own' });
      expect(ownOnly.summary.totals).toMatchObject({ usd: 4, teamUsd: 0, ownUsd: 4 });
    });
  });
});

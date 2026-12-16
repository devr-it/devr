import { describe, expect } from 'vitest';
import { budgetState, recordUsage } from './ai-usage';
import type { TeamUser } from './auth';
import {
  aiKeysPolicy,
  listMemberKeys,
  memberApiKeys,
  removeMemberKey,
  saveMemberKey,
  setAiKeysPolicy,
} from './member-keys';
import { type Sql } from './sql';
import { beforeAll, it, ownerSql } from '~/lib/.server/team/org.test-helper';

/*
 * Personal AI keys against a real database. Runs only with TEST_DATABASE_URL pointing at a
 * throwaway database; its Devr tables are emptied first.
 */

const url = process.env.TEST_DATABASE_URL;
const env = { DATABASE_URL: url, TEAM_SECRET_KEY: 'a'.repeat(64) };
const run = <T>(fn: (sql: Sql) => Promise<T>) => ownerSql(env, fn);
const accepting = (async () => new Response('{"data":[]}', { status: 200 })) as unknown as typeof fetch;
const KEY = `sk-ant-api03-${'q'.repeat(40)}`;

describe.skipIf(!url)('personal AI keys (Postgres)', () => {
  const users: Record<'member' | 'admin' | 'owner', TeamUser> = {} as never;

  beforeAll(async () => {
    await run(async (sql) => {
      await sql`truncate team_users, workspace_prefs, team_audit, ai_usage cascade`;

      for (const role of ['member', 'admin', 'owner'] as const) {
        const [row] = await sql<{ id: string }[]>`
          insert into team_users (email, name, password_hash, role)
          values (${`${role}@example.com`}, ${role}, 'x', ${role}) returning id`;
        users[role] = { id: row.id, email: `${role}@example.com`, name: role, role };
      }
    });
  });

  it('stores the key encrypted, shows only a hint, and gives it back only to its owner', async () => {
    await run(async (sql) => {
      expect((await saveMemberKey(sql, env, users.member, 'Anthropic', KEY, undefined, accepting)).ok).toBe(true);

      const [stored] = await sql<{ value_encrypted: string }[]>`select value_encrypted from member_ai_keys`;
      expect(stored.value_encrypted).not.toContain(KEY);

      const listed = await listMemberKeys(sql, users.member.id);
      expect(listed).toHaveLength(1);
      expect(JSON.stringify(listed)).not.toContain(KEY);

      expect(await memberApiKeys(sql, env, users.member.id)).toEqual({ Anthropic: KEY });
      expect(await memberApiKeys(sql, env, users.admin.id)).toEqual({});
    });
  });

  it('leaves spend on a personal key out of the team’s budgets', async () => {
    await run(async (sql) => {
      const tokens = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

      const call = {
        userId: users.member.id,
        project: null,
        provider: 'Anthropic',
        model: 'claude-opus-5-5',
        task: 'build',
        tokens,
      };
      await recordUsage(sql, [{ ...call, ownKey: true }]);

      let state = await budgetState(sql, users.member.id);
      expect(state.personTodayUsd).toBe(0);
      expect(state.workspaceMonthUsd).toBe(0);

      await recordUsage(sql, [call]);
      state = await budgetState(sql, users.member.id);
      expect(state.workspaceMonthUsd).toBeGreaterThan(0);
    });
  });

  it('lets only the owner choose who pays, and maps the earlier values', async () => {
    await run(async (sql) => {
      expect(await aiKeysPolicy(sql)).toBe('shared-byok');
      expect((await setAiKeysPolicy(sql, users.member, 'byok')).ok).toBe(false);
      expect((await setAiKeysPolicy(sql, users.admin, 'byok')).ok).toBe(false);
      expect((await setAiKeysPolicy(sql, users.owner, 'shared')).ok).toBe(true);
      expect(await aiKeysPolicy(sql)).toBe('shared');
      expect((await setAiKeysPolicy(sql, users.owner, 'own-required')).ok).toBe(true);
      expect(await aiKeysPolicy(sql)).toBe('byok');
    });
  });

  it('removes a key', async () => {
    await run(async (sql) => {
      await removeMemberKey(sql, users.member, 'Anthropic');
      expect(await listMemberKeys(sql, users.member.id)).toEqual([]);
    });
  });
});

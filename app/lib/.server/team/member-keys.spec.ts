import { describe, expect, it } from 'vitest';
import { keysForRequest, saveMemberKey, withoutTeamAiKeys } from './member-keys';
import type { Sql } from './sql';

describe('keysForRequest', () => {
  it('shared: only the organization’s key, personal keys ignored', () => {
    expect(keysForRequest({ OpenAI: 'sk-x' }, 'shared')).toEqual({ ownOnly: false, useOwnKeys: false, blocked: null });
    expect(keysForRequest({}, 'shared', false).blocked).toMatch(/Ask the owner/);
  });

  it('uses only the person’s own services when they have a key', () => {
    expect(keysForRequest({ OpenAI: 'sk-x' }, 'shared-byok')).toEqual({
      ownOnly: true,
      useOwnKeys: true,
      blocked: null,
    });
    expect(keysForRequest({ Anthropic: 'sk-x' }, 'byok')).toEqual({ ownOnly: true, useOwnKeys: true, blocked: null });
  });

  it('falls back to the team’s keys when allowed', () => {
    expect(keysForRequest({}, 'shared-byok')).toEqual({ ownOnly: false, useOwnKeys: true, blocked: null });
  });

  it('asks people to connect their own AI when the team has no key at all', () => {
    expect(keysForRequest({}, 'shared-byok', false).blocked).toMatch(/OpenRouter/);
  });

  it('says where to add a key when the team requires everyone’s own', () => {
    expect(keysForRequest({}, 'byok').blocked).toMatch(/Settings → Models/);
  });
});

describe('withoutTeamAiKeys', () => {
  it('drops only the AI service keys', () => {
    const env = { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', OPEN_ROUTER_API_KEY: 'r', DATABASE_URL: 'db' };
    expect(withoutTeamAiKeys(env)).toEqual({ DATABASE_URL: 'db' });
    expect(env.ANTHROPIC_API_KEY).toBe('a');
  });
});

describe('saveMemberKey', () => {
  const user = { id: '00000000-0000-0000-0000-000000000001', email: 'a@b.c', name: 'A', role: 'member' as const };
  const env = { DATABASE_URL: 'postgres://x', TEAM_SECRET_KEY: 'k'.repeat(64) };

  const neverSql = (() => {
    throw new Error('should not write');
  }) as unknown as Sql;

  it('refuses an unknown service and an empty or spaced key without calling anyone', async () => {
    const fetchSpy = (async () => {
      throw new Error('should not call the provider');
    }) as unknown as typeof fetch;

    expect((await saveMemberKey(neverSql, env, user, 'Google', 'k', undefined, fetchSpy)).ok).toBe(false);
    expect((await saveMemberKey(neverSql, env, user, 'Anthropic', '  ', undefined, fetchSpy)).message).toMatch(/Paste/);
    expect((await saveMemberKey(neverSql, env, user, 'Anthropic', 'a b', undefined, fetchSpy)).ok).toBe(false);
  });

  it('does not save a key the provider rejects', async () => {
    const rejecting = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;

    const result = await saveMemberKey(
      neverSql,
      env,
      user,
      'Anthropic',
      `sk-ant-${'x'.repeat(40)}`,
      undefined,
      rejecting,
    );

    expect(result.ok).toBe(false);
  });
});

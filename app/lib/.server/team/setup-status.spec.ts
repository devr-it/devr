import { CLOUD_CODE_PRESENT } from '@devr/cloud/present';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * Whether first-run setup still needs an AI key. Community: only when the
 * team has no key and nobody chose personal keys. Devr Cloud: never, since AI
 * runs on the platform's keys, and personal keys are never reported as chosen.
 */

const rows = vi.hoisted(() => ({ perPerson: true, saved: false }));

vi.mock('./sql', async (importOriginal) => {
  const withSql = (_env: unknown, fn: (sql: unknown) => unknown) => {
    const sql = (strings: TemplateStringsArray | unknown) => {
      if (!Array.isArray((strings as TemplateStringsArray).raw)) {
        return strings;
      }

      const text = (strings as TemplateStringsArray).join('?');

      if (text.includes('team_users')) {
        return Promise.resolve([{ admin: true }]);
      }

      if (text.includes('ai_keys_policy')) {
        return Promise.resolve([{ perPerson: rows.perPerson }]);
      }

      return Promise.resolve([{ saved: rows.saved }]);
    };

    return fn(sql);
  };

  return {
    ...(await importOriginal<object>()),
    withSql,
    withSystem: (env: unknown, _reason: string, fn: (sql: unknown) => unknown) => withSql(env, fn),
  };
});

const { getSetupStatus, invalidateWorkspaceCache } = await import('./workspace-keys');

const env = { DATABASE_URL: 'postgres://test' };

beforeEach(() => {
  invalidateWorkspaceCache();
  rows.perPerson = false;
  rows.saved = false;
});

describe('setup status', () => {
  it('Community: asks for an AI key when there is none', async () => {
    expect(await getSetupStatus(env)).toEqual({ hasAdmin: true, hasAiKey: false, aiPerPerson: false });
  });

  it('Community: personal keys count as ready', async () => {
    rows.perPerson = true;
    expect(await getSetupStatus(env)).toMatchObject({ hasAiKey: true, aiPerPerson: true });
  });

  it.skipIf(!CLOUD_CODE_PRESENT)('Devr Cloud: AI is always included, never personal', async () => {
    rows.perPerson = true;
    expect(await getSetupStatus({ ...env, DEVR_EDITION: 'cloud' })).toEqual({
      hasAdmin: true,
      hasAiKey: true,
      aiPerPerson: false,
    });
  });
});

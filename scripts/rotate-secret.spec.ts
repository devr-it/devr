import { describe, expect, it } from 'vitest';
import { planRotation, SEALED_TABLES } from './rotate-secret.mjs';
import { decryptSecret, encryptSecret } from '../app/lib/.server/team/secrets';
import type { TeamEnv } from '../app/lib/.server/team/sql';

const OLD = 'o'.repeat(40);
const NEW = 'n'.repeat(40);
const oldEnv = { TEAM_SECRET_KEY: OLD } as TeamEnv;
const newEnv = { TEAM_SECRET_KEY: NEW } as TeamEnv;

describe('TEAM_SECRET_KEY rotation', () => {
  it('reads with the previous key while a rotation is under way, and writes with the new one', async () => {
    const sealed = await encryptSecret(oldEnv, 'sk-ant-secret', 'workspace:ANTHROPIC_API_KEY');
    const rotating = { TEAM_SECRET_KEY: NEW, TEAM_SECRET_KEY_PREVIOUS: OLD } as TeamEnv;

    await expect(decryptSecret(newEnv, sealed, 'workspace:ANTHROPIC_API_KEY')).rejects.toThrow();
    expect(await decryptSecret(rotating, sealed, 'workspace:ANTHROPIC_API_KEY')).toBe('sk-ant-secret');

    // The previous key never opens a row under another context.
    await expect(decryptSecret(rotating, sealed, 'workspace:OTHER')).rejects.toThrow();

    const fresh = await encryptSecret(rotating, 'x', 'c');
    expect(await decryptSecret(newEnv, fresh, 'c')).toBe('x');
  });

  it('plans re-encryption of old rows, skips rows on the new key, and reports unreadable ones', async () => {
    const context = SEALED_TABLES.find((spec) => spec.table === 'team_project_secrets')!.context({
      project_id: 'p1',
      env: 'prod',
      name: 'STRIPE_SECRET_KEY',
    });
    expect(context).toBe('project-secret:p1:prod:STRIPE_SECRET_KEY');

    const rows = [
      {
        table: 'team_project_secrets',
        keyValues: { project_id: 'p1' },
        context,
        sealed: await encryptSecret(oldEnv, 'sk_live_1', context),
      },
      {
        table: 'workspace_connectors',
        keyValues: { id: 1 },
        context: 'workspace-connectors',
        sealed: await encryptSecret(newEnv, '{}', 'workspace-connectors'),
      },
      {
        table: 'workspace_settings',
        keyValues: { name: 'X' },
        context: 'workspace:X',
        sealed: await encryptSecret({ TEAM_SECRET_KEY: 'z'.repeat(40) } as TeamEnv, 'lost', 'workspace:X'),
      },
    ];

    const plan = await planRotation(rows, { oldKey: OLD, newKey: NEW });

    expect(plan.updates).toHaveLength(1);
    expect(plan.current).toHaveLength(1);
    expect(plan.unreadable).toHaveLength(1);
    expect(await decryptSecret(newEnv, plan.updates[0].next, context)).toBe('sk_live_1');
    expect(plan.updates[0].next.startsWith('v1.')).toBe(true);
  });

  it('refuses weak or identical keys', async () => {
    await expect(planRotation([], { oldKey: OLD, newKey: 'short' })).rejects.toThrow(/32/);
    await expect(planRotation([], { oldKey: OLD, newKey: OLD })).rejects.toThrow(/same/);
  });
});

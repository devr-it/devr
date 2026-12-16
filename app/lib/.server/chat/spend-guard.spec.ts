import { describe, expect, it } from 'vitest';
import {
  budgetPauseResponse,
  budgetReachedError,
  keyPolicyError,
  pickedModelError,
  spendingBlock,
  type PickedModelCheck,
} from './spend-guard';
import { DEFAULT_BUDGETS, type AiBudgets } from '~/lib/team/ai-usage';

const budgets: AiBudgets = {
  perBuildUsd: 5,
  perPersonDailyUsd: 10,
  perPersonMonthlyUsd: null,
  workspaceMonthlyUsd: 100,
};

const nothingSpent = { buildUsd: 0, personTodayUsd: 0, personMonthUsd: 0, workspaceMonthUsd: 0 };

describe('keyPolicyError', () => {
  it('is a non-retryable 402 when the key policy blocks the request', () => {
    const error = keyPolicyError('Connect your own AI.');

    expect(error?.status).toBe(402);
    expect(error?.body).toMatchObject({ message: 'Connect your own AI.', isRetryable: false });
    expect(keyPolicyError(null)).toBeNull();
  });
});

describe('spendingBlock', () => {
  it('passes a request within every limit', () => {
    expect(spendingBlock(budgets, nothingSpent, false)).toBeNull();
  });

  it('stops at the daily cap', () => {
    expect(spendingBlock(budgets, { ...nothingSpent, personTodayUsd: 10 }, false)?.kind).toBe('daily');
  });

  it('pauses a build past its per-build limit', () => {
    expect(spendingBlock(budgets, { ...nothingSpent, buildUsd: 5.1 }, false)?.kind).toBe('build');
  });

  it("does not hold the person's own keys to the team's caps, but keeps the per-build pause", () => {
    const overTeamCaps = { buildUsd: 0, personTodayUsd: 50, personMonthUsd: 50, workspaceMonthUsd: 500 };

    expect(spendingBlock(budgets, overTeamCaps, true)).toBeNull();
    expect(spendingBlock(budgets, { ...overTeamCaps, buildUsd: 6 }, true)?.kind).toBe('build');
  });

  it('turns a cap into a budget_reached 402', () => {
    const block = spendingBlock(budgets, { ...nothingSpent, workspaceMonthUsd: 100 }, false)!;
    const error = budgetReachedError(block);

    expect(error.status).toBe(402);
    expect(error.body.message).toBe(block.message);
  });
});

describe('pickedModelError', () => {
  const check = (overrides: Partial<PickedModelCheck> = {}): PickedModelCheck => ({
    ownKeysOnly: true,
    provider: 'OpenAI',
    ownKeys: { Anthropic: 'own-key' },
    policy: 'shared-byok',
    budgets,
    spent: nothingSpent,
    ...overrides,
  });

  it('allows a model from a service the person has a key for, or any model on shared keys', () => {
    expect(pickedModelError(check({ provider: 'Anthropic' }))).toBeNull();
    expect(pickedModelError(check({ ownKeysOnly: false }))).toBeNull();
    expect(pickedModelError(check({ provider: '' }))).toBeNull();
  });

  it('refuses a model from another service when the team requires own keys', () => {
    const error = pickedModelError(check({ policy: 'byok' }));

    expect(error?.status).toBe(402);
    expect(error?.body.message).toMatch(/You don’t have a OpenAI key saved/);
  });

  it("runs it on the team's key within the team's caps, ignoring the per-build limit", () => {
    expect(pickedModelError(check({ spent: { ...nothingSpent, buildUsd: 50 } }))).toBeNull();
    expect(pickedModelError(check({ spent: { ...nothingSpent, personTodayUsd: 11 } }))?.status).toBe(402);
  });
});

describe('budgetPauseResponse', () => {
  it('ends the reply with a budget pause and no model call', async () => {
    const response = budgetPauseResponse([{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'go on' }] }], {
      kind: 'build',
      spentUsd: 6.5,
      limitUsd: DEFAULT_BUDGETS.perBuildUsd!,
      message: 'Keep going?',
    });

    const body = await response.text();

    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(body).toContain('"type":"data-budget"');
    expect(body).toContain('"spentUsd":6.5');
    expect(body).toContain('"finishReason":"stop"');
  });
});

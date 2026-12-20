import type { ActionFunctionArgs } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * api.chat checks spending before it calls any model: a build that has used up
 * its own allowance is paused (streamed notice, no model call), and the daily
 * or monthly caps of team mode answer a friendly 402.
 */

const stub = vi.hoisted(() => ({ streamText: vi.fn(), planRoute: vi.fn(), budgetState: vi.fn() }));

vi.mock('~/lib/.server/llm/orchestration/stream-text', () => ({ streamText: stub.streamText }));
vi.mock('~/lib/security', () => ({ withSecurity: <T>(handler: T) => handler }));
vi.mock('~/lib/.server/llm/inference/router', async (original) => ({
  ...(await original<object>()),
  planRoute: stub.planRoute,
}));
vi.mock('~/lib/.server/team/ai-usage', () => ({ budgetState: stub.budgetState, recordUsage: vi.fn() }));
vi.mock('~/lib/.server/team/sql', async (original) => ({
  ...(await original<object>()),
  withSql: (_env: unknown, run: (sql: unknown) => unknown) => run({}),
}));

const { action } = await import('./api.chat');

const ask = { id: 'u-ask', role: 'user', parts: [{ type: 'text', text: 'build me an app' }] };

/** An earlier assistant turn whose recorded usage cost `usd`. */
function spent(usd: number) {
  const usage = { promptTokens: 10, completionTokens: 10, totalTokens: 20, usd };
  return { id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'data-usage', data: usage }] };
}

function post(messages: unknown[], context: Record<string, unknown> = {}) {
  const request = new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages, chatMode: 'build' }),
  });

  return action({ request, context } as unknown as ActionFunctionArgs);
}

const member = { id: 'u1', email: 'mona@example.com', name: 'Mona', role: 'member' };

// The workspace holds its own AI key, so these turns run on it and under its limits.
const team = {
  cloudflare: { env: { DATABASE_URL: 'postgres://test', ANTHROPIC_API_KEY: 'test-team-key' } },
  teamUser: member,
};

function limits(budgets: Record<string, number | null>, personTodayUsd: number, workspaceMonthUsd: number) {
  stub.budgetState.mockResolvedValue({
    budgets: { perBuildUsd: null, perPersonDailyUsd: null, workspaceMonthlyUsd: null, ...budgets },
    personTodayUsd,
    workspaceMonthUsd,
  });
}

beforeEach(() => {
  Object.values(stub).forEach((mock) => mock.mockReset());
});

describe('spending limits in api.chat', () => {
  it('pauses a solo build over its per-build allowance and never reaches the model', async () => {
    const response = await post([ask, spent(6.2)]);
    const stream = await response.text();

    expect(response.status).toBe(200);

    for (const piece of ['"type":"data-budget"', '"spentUsd":6.2', '"limitUsd":6']) {
      expect(stream).toContain(piece);
    }

    expect(stub.planRoute).not.toHaveBeenCalled();
    expect(stub.streamText).not.toHaveBeenCalled();
  });

  it('follows the workspace limits in team mode, where no per-build limit means no pause', async () => {
    limits({}, 0, 0);
    stub.planRoute.mockRejectedValue(new Error('stop here'));

    // Routing comes after the pause check; the stub ends the request there.
    await expect(post([ask, spent(50)], team)).rejects.toThrow('stop here');
    expect(stub.planRoute).toHaveBeenCalled();
  });

  it('points people to Settings → Models when the workspace has no AI key', async () => {
    const keyless = { ...team, cloudflare: { env: { DATABASE_URL: 'postgres://test' } } };
    const response = await post([ask], keyless);

    expect(response.status).toBe(402);
    expect(((await response.json()) as { message: string }).message).toMatch(/Settings → Models/);
    expect(stub.streamText).not.toHaveBeenCalled();
  });

  it('stops at the person’s daily cap with a 402 that is not worth retrying', async () => {
    limits({ perBuildUsd: 3, perPersonDailyUsd: 10 }, 10.5, 40);

    const response = await post([ask], team);
    const answer = (await response.json()) as { message: string; isRetryable: boolean };

    expect(response.status).toBe(402);
    expect(answer.message).toMatch(/today’s AI budget of \$10\.00/);
    expect(answer.isRetryable).toBe(false);
    expect(stub.budgetState).toHaveBeenCalledWith({}, 'u1');
    expect(stub.streamText).not.toHaveBeenCalled();
  });

  it('stops at the workspace’s monthly cap with a 402', async () => {
    limits({ perBuildUsd: 3, workspaceMonthlyUsd: 100 }, 0, 100);

    const response = await post([ask], team);

    expect(response.status).toBe(402);
    expect(((await response.json()) as { message: string }).message).toMatch(/this month’s AI budget of \$100\.00/);
  });
});

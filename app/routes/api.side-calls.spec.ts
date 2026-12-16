import type { ActionFunctionArgs } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The one-shot model calls outside the chat (product brief, check plan,
 * next-step suggestions, Hub drafts, Design System Studio) in Community:
 * team mode applies the key policy and the daily and monthly limits before
 * any model call and records each call's usage under its own task name;
 * nothing is ever metered by the edition; solo mode keeps using the cookie keys.
 */

const { generateText, languageModel, memberApiKeys, aiKeysPolicy, budgetState, recordUsage } = vi.hoisted(() => ({
  generateText: vi.fn(),
  languageModel: vi.fn(),
  memberApiKeys: vi.fn(),
  aiKeysPolicy: vi.fn(),
  budgetState: vi.fn(),
  recordUsage: vi.fn(),
}));

const chargeUsage = vi.hoisted(() => vi.fn());

vi.mock('ai', async (importOriginal) => ({ ...(await importOriginal<object>()), generateText }));
vi.mock('~/lib/.server/models', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  languageModel,
}));
vi.mock('~/lib/.server/edition', async () => {
  const { COMMUNITY_EDITION } = await import('~/lib/edition');
  return { getEdition: async () => ({ ...COMMUNITY_EDITION, chargeUsage }) };
});
vi.mock('~/lib/.server/team/ai-usage', () => ({ budgetState, recordUsage }));
vi.mock('~/lib/.server/team/member-keys', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  memberApiKeys,
  aiKeysPolicy,
}));
vi.mock('~/lib/.server/team/sql', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withSql: (_env: unknown, fn: (sql: unknown) => unknown) => fn({}),
}));

const routes = {
  brief: (await import('./api.brief')).action,
  qaPlan: (await import('./api.qa-plan')).action,
  suggestions: (await import('./api.suggestions')).action,
  hubGenerate: (await import('./api.hub.generate')).action,
  hubStudio: (await import('./api.hub.studio')).action,
};

const MODEL = 'claude-sonnet-4-6';
const PICKED = { model: MODEL, provider: { name: 'Anthropic' } };

interface RouteCase {
  name: string;
  task: string;
  teamOnly: boolean;
  send: (context: Record<string, unknown>, cookie?: string) => Promise<Response>;
}

function post(action: (args: ActionFunctionArgs) => Promise<Response>, path: string, body: unknown) {
  return (context: Record<string, unknown>, cookie?: string) =>
    action({
      request: new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(body),
      }),
      context,
    } as unknown as ActionFunctionArgs);
}

function studio(context: Record<string, unknown>, cookie?: string) {
  const form = new FormData();
  form.set('kind', 'skill');
  form.set('message', 'How we handle API errors');
  form.set('model', MODEL);
  form.set('provider', 'Anthropic');

  return routes.hubStudio({
    request: new Request('http://localhost/api/hub/studio', {
      method: 'POST',
      body: form,
      headers: cookie ? { Cookie: cookie } : {},
    }),
    context,
  } as unknown as ActionFunctionArgs);
}

const SIDE_CALLS: RouteCase[] = [
  {
    name: 'product brief',
    task: 'brief',
    teamOnly: false,
    send: post(routes.brief, '/api/brief', { request: 'A todo app', ...PICKED }),
  },
  {
    name: 'check plan',
    task: 'qa-plan',
    teamOnly: false,
    send: post(routes.qaPlan, '/api/qa-plan', { brief: '', files: 'src/App.tsx', ...PICKED }),
  },
  {
    name: 'next-step suggestions',
    task: 'suggest',
    teamOnly: false,
    send: post(routes.suggestions, '/api/suggestions', { request: 'Build it', reply: 'Done.', ...PICKED }),
  },
  {
    name: 'Hub draft',
    task: 'hub-draft',
    teamOnly: true,
    send: post(routes.hubGenerate, '/api/hub/generate', { kind: 'skill', prompt: 'API error handling', ...PICKED }),
  },
  { name: 'Design System Studio', task: 'hub-studio', teamOnly: true, send: studio },
];

const usage = { inputTokens: 10_000, outputTokens: 2_000 };

const TEAM_ENV = { DATABASE_URL: 'postgres://test', ANTHROPIC_API_KEY: 'team-key' };
const member = { id: 'u-member', email: 'member@example.com', name: 'Member', role: 'member' };
const team = { cloudflare: { env: TEAM_ENV }, teamUser: member };

const NO_LIMITS = {
  budgets: { perBuildUsd: null, perPersonDailyUsd: null, perPersonMonthlyUsd: null, workspaceMonthlyUsd: null },
  personTodayUsd: 0,
  personMonthUsd: 0,
  workspaceMonthUsd: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  languageModel.mockImplementation((provider: string, model: string) => ({ provider, model }));
  generateText.mockResolvedValue({ text: '{"name":"Draft","reply":"Here it is."}', usage });
  memberApiKeys.mockResolvedValue({});
  aiKeysPolicy.mockResolvedValue('shared-byok');
  budgetState.mockResolvedValue(NO_LIMITS);
});

describe.each(SIDE_CALLS)('$name in Community', ({ task, teamOnly, send }) => {
  it('refuses at the daily limit before any model call', async () => {
    budgetState.mockResolvedValue({
      ...NO_LIMITS,
      budgets: { ...NO_LIMITS.budgets, perPersonDailyUsd: 5 },
      personTodayUsd: 6,
      personMonthUsd: 6,
    });

    const response = await send(team);

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ code: 'budget_reached', error: expect.stringMatching(/budget/) });
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses when the team requires own keys and the person has none', async () => {
    aiKeysPolicy.mockResolvedValue('byok');

    const response = await send(team);

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ code: 'own_key_required' });
    expect(generateText).not.toHaveBeenCalled();
  });

  it(`records the call's usage as "${task}" for the person, and charges nothing`, async () => {
    const response = await send(team);

    expect(response.status).toBe(200);
    expect(recordUsage).toHaveBeenCalledTimes(1);

    const [, rows] = recordUsage.mock.calls[0] as [unknown, Array<Record<string, unknown>>];
    expect(rows).toEqual([
      expect.objectContaining({ userId: 'u-member', task, tokens: expect.objectContaining({ input: 10_000 }) }),
    ]);
    expect(chargeUsage).not.toHaveBeenCalled();
  });

  it('uses the person’s own key when they saved one', async () => {
    memberApiKeys.mockResolvedValue({ Anthropic: 'personal-key' });

    await send(team);

    expect(languageModel.mock.calls[0][2].apiKeys).toEqual({ Anthropic: 'personal-key' });

    const [, rows] = recordUsage.mock.calls[0] as [unknown, Array<Record<string, unknown>>];
    expect(rows[0]).toMatchObject({ ownKey: true });
  });

  if (!teamOnly) {
    it('solo mode: runs on the cookie keys with no limits and records nothing', async () => {
      const cookie = 'apiKeys=' + encodeURIComponent(JSON.stringify({ Anthropic: 'cookie-key' }));

      const response = await send({ cloudflare: { env: {} } }, cookie);

      expect(response.status).toBe(200);
      expect(languageModel.mock.calls[0][2].apiKeys).toEqual({ Anthropic: 'cookie-key' });
      expect(budgetState).not.toHaveBeenCalled();
      expect(recordUsage).not.toHaveBeenCalled();
    });
  }
});

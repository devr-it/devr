/*
 * POST /api/enhancer end to end with the model call replaced: validation and
 * security, the plain-text stream (and its rate-limit marker), error mapping,
 * and in team mode the key policy, spending limits and usage records.
 */
import * as fc from 'fast-check';
import type { ActionFunctionArgs } from 'react-router';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { extractPropertiesFromMessage as routingOf } from '~/lib/.server/llm/inference/utils';
import type { AnyMessage } from '~/lib/common/messages/conversation';
import { RATE_LIMIT_STREAM_MARKER as MARKER } from '~/lib/hooks/prompt-enhancer-stream';

interface ModelCall {
  messages: AnyMessage[];
  apiKeys: Record<string, string>;
  options: { system: string; onStepEnd?: (event: { usage?: unknown }) => Promise<void> };
}

const fake = vi.hoisted(() => ({
  model: vi.fn(),
  budgets: vi.fn(),
  record: vi.fn(),
  access: vi.fn(),
}));

vi.mock('~/lib/.server/llm/orchestration/stream-text', () => ({ streamText: fake.model }));
vi.mock('~/lib/.server/team/ai-usage', () => ({ budgetState: fake.budgets, recordUsage: fake.record }));
vi.mock('~/lib/.server/team/store', () => ({ getProjectAccess: fake.access }));
vi.mock('~/lib/.server/team/sql', async (original) => ({
  ...(await original<object>()),
  withSql: (_env: unknown, run: (sql: unknown) => unknown) => run({}),
}));

const { action } = await import('./api.enhancer');

/* A fresh client address per request keeps the real per-client limiter out of every test but its own. */
let requests = 0;

const freshAddress = () => {
  requests++;
  return `172.16.${Math.floor(requests / 200) % 200}.${(requests % 200) + 1}`;
};

/**
 * A fullStream that hands out `items` one read at a time, then runs `atEnd`
 * (where the SDK would report usage) before closing.
 */
const partsOf = (...items: unknown[]) => drip(items);

function drip(items: unknown[], atEnd?: () => Promise<void> | undefined) {
  const queue = [...items];

  return new ReadableStream<unknown>({
    async pull(sink) {
      if (queue.length) {
        sink.enqueue(queue.shift());
        return;
      }

      await atEnd?.();
      sink.close();
    },
  });
}

interface Send {
  body?: unknown;
  headers?: Record<string, string>;
  context?: Record<string, unknown>;
  method?: string;
}

function send({ body, headers = {}, context = {}, method = 'POST' }: Send) {
  const init: RequestInit = { method, headers };

  if (method === 'POST') {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }

  return action({
    request: new Request('http://localhost/api/enhancer', init),
    context: { clientAddress: freshAddress(), ...context },
  } as unknown as ActionFunctionArgs);
}

const GOOD = { message: 'Build a recipe box', model: 'swift-1', provider: { name: 'Northwind' } };

const member = { id: 'm-7', email: 'sam@example.com', name: 'Sam', role: 'member' };

// The team has its own AI key, so team requests run on it and under its limits.
const TEAM = {
  cloudflare: { env: { DATABASE_URL: 'postgres://team-db', ANTHROPIC_API_KEY: 'team-ai-key' } },
  teamUser: member,
};

const UNLIMITED = {
  budgets: { perBuildUsd: 2, perPersonDailyUsd: null, workspaceMonthlyUsd: null },
  personTodayUsd: 0,
  personMonthUsd: 0,
  workspaceMonthUsd: 0,
};

const IMPROVED = 'Clearer prompt';

beforeEach(() => {
  vi.clearAllMocks();
  fake.model.mockReset();
  fake.budgets.mockResolvedValue(UNLIMITED);
  fake.access.mockResolvedValue('none');

  // As the SDK does: onStepEnd fires with the usage once the stream has been read to its end.
  fake.model.mockImplementation(async ({ options }: ModelCall) => ({
    fullStream: drip(
      [
        { type: 'text-delta', text: 'Clearer ' },
        { type: 'reasoning-delta', text: 'thinking out loud' },
        { type: 'text-delta', text: 'prompt' },
      ],
      () => options.onStepEnd?.({ usage: { inputTokens: 80, outputTokens: 12 } }),
    ),
  }));
});

describe('POST /api/enhancer, solo mode', () => {
  it('sends the prompt to the chosen model with cookie keys only, and streams text back (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-z0-9-]{0,16}$/),
        fc.stringMatching(/^[a-z][a-z0-9-]{0,16}$/),
        fc.stringMatching(/^[A-Za-z0-9 ,.!?]{1,60}$/).filter((text) => text.trim() !== ''),
        async (model, vendor, message) => {
          fake.model.mockClear();

          const response = await send({
            body: { message, model, provider: { name: vendor }, apiKeys: { [vendor]: 'from-body' } },
            headers: { Cookie: `apiKeys=${encodeURIComponent(JSON.stringify({ [vendor]: 'from-cookie' }))}` },
          });

          expect(response.status).toBe(200);
          expect(await response.text()).toBe(IMPROVED);

          const [sent] = fake.model.mock.calls[0] as [ModelCall];
          const routing = routingOf(sent.messages[0]);
          const wrapped = /^<request>\r?\n([\s\S]*?)^<\/request>$/m.exec(routing.content);

          expect([routing.model, routing.provider]).toEqual([model, vendor]);
          expect(wrapped?.[1].trim()).toBe(message.trim());
          expect(sent.apiKeys).toStrictEqual({ [vendor]: 'from-cookie' });
          expect(sent.options.system).toMatch(/reply with the improved prompt only/i);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('streams with event-stream headers that keep proxies from buffering', async () => {
    const response = await send({ body: GOOD });

    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(response.headers.get('Cache-Control')).toBe('no-cache');
    await response.text();
  });

  it.each([
    { what: 'cut-off JSON', body: '{"message":"half' },
    { what: 'no provider', body: { message: 'x', model: 'swift-1' } },
    { what: 'a provider without a name', body: { message: 'x', model: 'swift-1', provider: {} } },
    { what: 'an empty message', body: { ...GOOD, message: '' } },
  ])('answers 400 for $what and never calls a model', async ({ body }) => {
    const response = await send({ body });

    expect(response.status).toBe(400);
    expect(fake.model).not.toHaveBeenCalled();
  });

  it('answers 413 for a body over the size limit', async () => {
    const response = await send({ body: { ...GOOD, message: 'y'.repeat(5 * 1024 * 1024) } });

    expect(response.status).toBe(413);
    expect(fake.model).not.toHaveBeenCalled();
  });

  it('ends the text with the marker when the provider rate-limits mid-stream (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          { statusCode: 429, message: 'please wait' },
          { statusCode: 500, message: 'Rate limit reached for org' },
          { statusCode: undefined, message: 'TOO MANY REQUESTS' },
          { statusCode: undefined, message: 'upstream said 429' },
        ),
        async ({ statusCode, message }) => {
          fake.model.mockResolvedValueOnce({
            fullStream: partsOf(
              { type: 'text-delta', text: 'Partial' },
              { type: 'error', error: Object.assign(new Error(message), { statusCode }) },
              { type: 'text-delta', text: 'dropped' },
            ),
          });

          expect(await (await send({ body: GOOD })).text()).toBe(`Partial${MARKER}`);
        },
      ),
    );
  });

  it('carries on past an error part that is not a rate limit', async () => {
    fake.model.mockResolvedValueOnce({
      fullStream: partsOf(
        { type: 'text-delta', text: 'one ' },
        { type: 'error', error: new Error('transient glitch') },
        { type: 'text-delta', text: 'two' },
      ),
    });

    expect(await (await send({ body: GOOD })).text()).toBe('one two');
  });

  it('answers 429, marked retryable, when the provider refuses before streaming', async () => {
    fake.model.mockRejectedValueOnce(Object.assign(new Error('quota'), { statusCode: 429 }));

    const response = await send({ body: GOOD });

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ statusCode: 429, isRetryable: true });
  });

  it('treats a missing API key as a 4xx credential problem', async () => {
    fake.model.mockRejectedValueOnce(new Error('No API key configured for Northwind'));

    const { status } = await send({ body: GOOD });

    expect(status >= 400 && status < 500).toBe(true);
  });

  it('answers a 5xx for any other failure to start', async () => {
    fake.model.mockRejectedValueOnce(new Error('unexpected crash'));

    expect((await send({ body: GOOD })).status).toBeGreaterThanOrEqual(500);
  });

  it('allows POST only', async () => {
    const response = await send({ method: 'GET' });

    expect(response.status).toBe(405);
    expect(fake.model).not.toHaveBeenCalled();
  });

  it('refuses a request from a foreign origin', async () => {
    const response = await send({ body: GOOD, headers: { Origin: 'https://attacker.example' } });

    expect(response.status).toBe(403);
    expect(fake.model).not.toHaveBeenCalled();
  });

  it('stops one client after 100 requests', async () => {
    const sameClient = { clientAddress: '198.51.100.23' };
    const statuses: number[] = [];

    for (let n = 0; n <= 100; n++) {
      const response = await send({ body: GOOD, context: sameClient });
      await response.text();
      statuses.push(response.status);
    }

    expect(new Set(statuses.slice(0, 100))).toEqual(new Set([200]));
    expect(statuses[100]).toBe(429);
    expect(fake.model).toHaveBeenCalledTimes(100);
  });

  it('checks no budgets and records no usage', async () => {
    expect(await (await send({ body: { ...GOOD, projectId: 'p-any' } })).text()).toBe(IMPROVED);
    expect(fake.budgets).not.toHaveBeenCalled();
    expect(fake.record).not.toHaveBeenCalled();
  });
});

describe('POST /api/enhancer, team mode', () => {
  it('asks the person to connect their own AI when the team has no key, before any model call', async () => {
    const response = await send({
      body: GOOD,
      context: { ...TEAM, cloudflare: { env: { DATABASE_URL: 'postgres://team-db' } } },
    });

    const body = (await response.json()) as { message: string; isRetryable: boolean };

    expect(response.status).toBe(402);
    expect(body.message).toContain('Settings → Models');
    expect(body.isRetryable).toBe(false);
    expect(fake.model).not.toHaveBeenCalled();
  });

  it.each([
    {
      limit: 'a personal daily limit',
      budgets: { perBuildUsd: null, perPersonDailyUsd: 5, workspaceMonthlyUsd: null },
      spent: { personTodayUsd: 5.01, workspaceMonthUsd: 0 },
      says: /today’s AI budget of \$5\.00/,
    },
    {
      limit: 'the workspace monthly limit',
      budgets: { perBuildUsd: null, perPersonDailyUsd: null, workspaceMonthlyUsd: 250 },
      spent: { personTodayUsd: 0, workspaceMonthUsd: 250 },
      says: /this month’s AI budget of \$250\.00/,
    },
    {
      limit: 'a personal monthly limit',
      budgets: { perBuildUsd: null, perPersonDailyUsd: null, workspaceMonthlyUsd: null, perPersonMonthlyUsd: 40 },
      spent: { personTodayUsd: 0, personMonthUsd: 41, workspaceMonthUsd: 0 },
      says: /AI budget of \$40\.00 for this month/,
    },
  ])('answers 402 once $limit is used up, without a model call', async ({ budgets, spent, says }) => {
    fake.budgets.mockResolvedValue({ budgets, personMonthUsd: 0, ...spent });

    const response = await send({ body: GOOD, context: TEAM });
    const body = (await response.json()) as { message: string; isRetryable: boolean };

    expect(response.status).toBe(402);
    expect(body.message).toMatch(says);
    expect(body.isRetryable).toBe(false);
    expect(fake.budgets).toHaveBeenCalledWith({}, 'm-7');
    expect(fake.model).not.toHaveBeenCalled();
  });

  it('ignores the per-build limit, since rewriting a prompt is not a build', async () => {
    fake.budgets.mockResolvedValue({ ...UNLIMITED, budgets: { ...UNLIMITED.budgets, perBuildUsd: 0 } });

    const response = await send({ body: GOOD, context: TEAM });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(IMPROVED);
  });

  it.each([
    { projectId: 'p-mine', label: 'p-mine' },
    { projectId: 'p-theirs', label: null },
    { projectId: undefined, label: null },
  ])('records usage for the member with project $label when asked for $projectId', async ({ projectId, label }) => {
    fake.access.mockImplementation(async (_sql: unknown, _who: unknown, id: string) =>
      id === 'p-mine' ? 'edit' : 'none',
    );

    const response = await send({ body: { ...GOOD, projectId }, context: TEAM });

    expect(await response.text()).toBe(IMPROVED);
    expect(fake.record).toHaveBeenCalledTimes(1);

    const [rows] = fake.record.mock.calls[0].slice(1) as [Array<Record<string, unknown>>];

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: 'm-7',
      project: label,
      provider: 'Northwind',
      model: 'swift-1',
      task: 'enhance',
      ownKey: false,
    });
    expect(rows[0].tokens).toMatchObject({ input: 80, output: 12 });
  });
});

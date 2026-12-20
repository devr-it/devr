import * as ai from 'ai';
import * as aiTest from 'ai/test';
import type * as rr from 'react-router';
import { beforeEach, it, describe, vi, expect } from 'vitest';

/*
 * /api/chat with a scripted fake model behind the real SDK: the SSE stream the
 * browser receives, what is handed to stream-text, continuing after the output
 * limit, error redaction, and the key and skill rules for team members.
 */

type Chunk = Record<string, unknown>;
type SseEvent = Record<string, any>;

const seams = vi.hoisted(() => ({
  callModel: vi.fn(),
  plan: vi.fn(),
  ownKeys: vi.fn(),
  keyPolicy: vi.fn(),
  budget: vi.fn(),
  saveUsage: vi.fn(),
}));

vi.mock('~/lib/.server/llm/orchestration/stream-text', () => ({ streamText: seams.callModel }));
vi.mock('~/lib/security', () => ({ withSecurity: <H>(inner: H) => inner }));
vi.mock('~/lib/.server/llm/inference/router', async (orig) => ({ ...(await orig<object>()), planRoute: seams.plan }));
vi.mock('~/lib/.server/team/ai-usage', () => ({ budgetState: seams.budget, recordUsage: seams.saveUsage }));
vi.mock('~/lib/.server/team/member-keys', async (orig) => ({
  ...(await orig<object>()),
  memberApiKeys: seams.ownKeys,
  aiKeysPolicy: seams.keyPolicy,
}));
vi.mock('~/lib/.server/team/library', async (orig) => ({
  ...(await orig<object>()),
  listSkillCandidates: vi.fn(() => Promise.resolve([])),
  buildLibraryPrompt: vi.fn(() => Promise.resolve('WORKSPACE-LIBRARY-TEXT')),
}));
vi.mock('~/lib/.server/team/connectors', () => ({ applyWorkspaceConnectors: vi.fn(() => Promise.resolve({})) }));
vi.mock('~/lib/.server/team/sql', async (orig) => ({
  ...(await orig<object>()),
  withSql: (_env: unknown, run: (db: unknown) => unknown) => run({}),
}));

const route = await import('./api.chat');
const teamLibrary = await import('~/lib/.server/team/library');

const meter = {
  inputTokens: { total: 120, noCache: 50, cacheRead: 70, cacheWrite: 0 },
  outputTokens: { total: 30, reasoning: 0, text: 30 },
};

function says(text: string, why: 'stop' | 'length' = 'stop'): Chunk[] {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 'r' },
    { type: 'text-delta', id: 'r', delta: text },
    { type: 'text-end', id: 'r' },
    { type: 'finish', finishReason: { unified: why, raw: why }, usage: meter },
  ];
}

/** stream-text runs the real SDK on a fake model that plays these scripts one per call (the last repeats). */
function script(...turns: Chunk[][]) {
  let n = 0;

  const model = new aiTest.MockLanguageModelV4({
    doStream: () => {
      const chunks = turns[Math.min(n, turns.length - 1)];
      n += 1;

      return Promise.resolve({ stream: ai.simulateReadableStream({ chunks: chunks as never[] }) });
    },
  });

  seams.callModel.mockImplementation(({ options }: { options: Record<string, unknown> }) => {
    const { system: _sys, onToolCallRetry: _retry, ...passThrough } = options;
    return ai.streamText({ ...passThrough, model, prompt: 'probe' } as never);
  });

  return model;
}

function ask(text: string, modelName = 'claude-sonnet-4-5', provider = 'Anthropic') {
  const header = `[Model: ${modelName}]\n\n[Provider: ${provider}]\n\n`;
  return { id: `msg-${text.length}`, role: 'user', parts: [{ type: 'text', text: header + text }] };
}

function post(payload: Record<string, unknown>, extraContext: Record<string, unknown> = {}) {
  const request = new Request('http://studio.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const context = { cloudflare: { env: {} }, ...extraContext };

  return route.action({ request, context } as unknown as rr.ActionFunctionArgs);
}

/** Parsed `data:` events of an SSE response, without the terminator. */
async function events(res: Response): Promise<SseEvent[]> {
  const raw = await res.text();
  const lines = raw.split('\n').filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]');

  return lines.map((l) => JSON.parse(l.slice('data: '.length)));
}

const firstCall = () => seams.callModel.mock.calls[0][0];
const toolNames = (props: { options: { tools?: object } }) => Object.keys(props.options.tools ?? {});

const member = {
  cloudflare: { env: { DATABASE_URL: 'postgres://db.test/app', ANTHROPIC_API_KEY: 'workspace-key' } },
  teamUser: { id: 'member-9', email: 'sara@team.test', name: 'Sara', role: 'member' },
};

beforeEach(() => {
  vi.clearAllMocks();
  seams.plan.mockResolvedValue({ auto: false, task: 'build', main: null, fast: null, skills: [] });
  seams.ownKeys.mockResolvedValue({});
  seams.keyPolicy.mockResolvedValue('shared-byok');

  const noLimits = { perBuildUsd: null, perPersonDailyUsd: null, perPersonMonthlyUsd: null, workspaceMonthlyUsd: null };
  seams.budget.mockResolvedValue({ budgets: noLimits, personTodayUsd: 0, personMonthUsd: 0, workspaceMonthUsd: 0 });
});

describe('streaming a reply', () => {
  it('sends start, the text, a usage event and the two progress lines, then one finish', async () => {
    script(says('Your app is ready.'));

    const res = await post({ messages: [ask('Make a notes app')], chatMode: 'build' });
    const seen = await events(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');
    expect(seen[0].type).toBe('start');
    expect(seen.some((e) => e.type === 'text-delta' && e.delta === 'Your app is ready.')).toBe(true);

    const usage = seen.find((e) => e.type === 'data-usage')?.data;
    expect(usage).toMatchObject({ promptTokens: 120, completionTokens: 30, cacheReadTokens: 70 });
    expect(Number(usage?.usd ?? usage?.unpricedTokens)).toBeGreaterThan(0);

    const progress = seen.filter((e) => e.type === 'data-progress').map((e) => e.data.message);
    expect(progress).toEqual(['Generating Response', 'Response Generated']);
    expect(seen.filter((e) => e.type === 'finish').length).toBe(1);
  });

  it('gives stream-text the build tools, timeouts, abort signal and brief, without web search', async () => {
    script(says('done'));

    await events(await post({ messages: [ask('Make a notes app')], chatMode: 'build', webSearchEnabled: false }));

    const props = firstCall();
    expect(props).toMatchObject({ chatMode: 'build', cacheScope: 'chat', runtime: 'browser' });
    expect(toolNames(props)).toContain('workspace_read_file');
    expect(toolNames(props)).not.toContain('research_search');
    expect(props.options.timeout).toEqual({ chunkMs: 45_000 });
    expect(props.options.abortSignal instanceof AbortSignal).toBe(true);
    expect(typeof props.options.repairToolCall).toBe('function');
    expect(props.options.streamRetries).toBeUndefined();
    expect(props.teamGuidance).toContain('<build_brief>');
    expect(props.teamGuidance).not.toContain('WORKSPACE-LIBRARY-TEXT');
    expect(props.volatileGuidance).toBeUndefined();
  });

  it('passes no tools (and no tool repair) in discuss mode', async () => {
    script(says('Here is a plan.'));

    await events(await post({ messages: [ask('Plan a notes app')], chatMode: 'discuss' }));

    const props = firstCall();
    expect(props.chatMode).toBe('discuss');
    expect(props.options.tools).toBeUndefined();
    expect(props.options.repairToolCall).toBeUndefined();
  });

  it('uses the agent tools, step preparation and the agent time budget in agent mode', async () => {
    script(says('Thinking it through.'));

    await events(await post({ messages: [ask('Make a notes app')], chatMode: 'build', agentMode: true }));

    const props = firstCall();
    expect(toolNames(props)).toEqual(expect.arrayContaining(['build_finish', 'build_plan']));
    expect(typeof props.options.prepareStep).toBe('function');
    expect(props.options.streamRetries).toBe(0);
    expect(props.options.timeout).toEqual({ stepMs: 660_000, totalMs: 900_000 });
    expect(typeof props.options.onToolCallRetry).toBe('function');
  });

  it('asks for a continuation when the first reply hits the length limit', async () => {
    const model = script(says('Part one', 'length'), says(' and part two'));

    const seen = await events(await post({ messages: [ask('Write a very long essay')], chatMode: 'discuss' }));

    expect(model.doStreamCalls.length).toBe(2);
    expect(seams.callModel).toHaveBeenCalledTimes(2);

    const history = seams.callModel.mock.calls[1][0].messages as Array<{
      role: string;
      parts: Array<{ text: string }>;
    }>;
    expect(history.at(-2)).toMatchObject({ role: 'assistant', parts: [{ text: 'Part one' }] });
    expect(history.at(-1)?.parts[0].text.startsWith('[Model: claude-sonnet-4-5]\n\n[Provider: Anthropic]\n\n')).toBe(
      true,
    );
    expect(seen.filter((e) => e.type === 'text-delta').map((e) => e.delta)).toEqual(['Part one', ' and part two']);
    expect(seen.filter((e) => e.type === 'data-usage').length).toBe(1);
  });

  it('replaces a provider error with a generic message that leaks none of its details', async () => {
    const providerError = new ai.APICallError({
      message: 'secret-detail-message',
      url: 'https://llm.test/v1?key=secret-detail-key',
      requestBodyValues: {},
      responseBody: 'secret-detail-body',
      statusCode: 403,
    });
    script([
      { type: 'stream-start', warnings: [] },
      { type: 'error', error: providerError },
    ]);

    const text = await (await post({ messages: [ask('Make it')], chatMode: 'discuss' })).text();

    expect(text).toContain('"type":"error"');
    expect(text).toContain('Custom error:');
    expect(text.includes('secret-detail')).toBe(false);
  });

  it('turns a thrown stream-text error into an in-stream error without its text', async () => {
    seams.callModel.mockRejectedValue(new Error('No key configured for hidden-vendor'));

    const text = await (await post({ messages: [ask('Make it')], chatMode: 'discuss' })).text();

    expect(text).toContain('"type":"error"');
    expect(text.includes('hidden-vendor')).toBe(false);
  });
});

describe('team member requests', () => {
  it('adds workspace guidance and today’s date, and records usage as paid by the workspace', async () => {
    script(says('done'));

    await events(await post({ messages: [ask('Make a notes app')], chatMode: 'build', timeZone: 'UTC' }, member));

    const props = firstCall();
    expect(props.teamGuidance).toContain('WORKSPACE-LIBRARY-TEXT');
    expect(props.volatileGuidance).toMatch(/Today is/);
    expect(seams.saveUsage).toHaveBeenCalledWith({}, [expect.objectContaining({ userId: 'member-9', ownKey: false })]);
  });

  it('returns 402 for a hand-picked model whose service has no own key under an own-keys policy', async () => {
    seams.ownKeys.mockResolvedValue({ Anthropic: 'personal-key' });
    seams.keyPolicy.mockResolvedValue('byok');

    const res = await post({ messages: [ask('Make it', 'gpt-5.5', 'OpenAI')], chatMode: 'build' }, member);
    const payload = (await res.json()) as { message: string };

    expect(res.status).toBe(402);
    expect(payload.message).toMatch(/You don’t have a OpenAI key saved/);
    expect(seams.callModel).not.toHaveBeenCalled();
  });

  it('returns 402 pointing at Workspace keys when keys are shared but the workspace has none', async () => {
    seams.keyPolicy.mockResolvedValue('shared');

    const keyless = { ...member, cloudflare: { env: { DATABASE_URL: 'postgres://db.test/app' } } };
    const res = await post({ messages: [ask('Make it')], chatMode: 'build' }, keyless);

    expect(res.status).toBe(402);
    expect(((await res.json()) as { message: string }).message).toMatch(/Workspace keys/);
  });

  it('routes with only the member’s own keys and records the usage as their own', async () => {
    seams.ownKeys.mockResolvedValue({ Anthropic: 'personal-key' });
    script(says('done'));

    const withOpenAi = {
      ...member,
      cloudflare: { env: { DATABASE_URL: 'postgres://db.test/app', OPENAI_API_KEY: 'workspace-key' } },
    };
    await events(await post({ messages: [ask('Make it')], chatMode: 'build' }, withOpenAi));

    const planned = seams.plan.mock.calls[0][0];
    expect(planned.apiKeys).toMatchObject({ Anthropic: 'personal-key' });
    expect(planned.env.OPENAI_API_KEY).toBeUndefined();
    expect(firstCall().apiKeys).toMatchObject({ Anthropic: 'personal-key' });
    expect(seams.saveUsage).toHaveBeenCalledWith({}, [expect.objectContaining({ ownKey: true })]);
  });

  it('with workspace skills: routes over them, announces the picks, lists the Hub and offers use_skill', async () => {
    vi.mocked(teamLibrary.listSkillCandidates).mockResolvedValueOnce([
      { id: 'a11y', name: 'Accessible UI', description: 'Keyboard and contrast rules.', tags: [] },
      { id: 'lint', name: 'strict-lint', description: 'Imported lint skill.', tags: ['github'] },
    ]);
    seams.plan.mockResolvedValue({
      auto: false,
      task: 'build',
      main: null,
      fast: null,
      skills: [{ id: 'a11y', name: 'Accessible UI', why: 'relevant' }],
    });
    script(says('done'));

    const seen = await events(await post({ messages: [ask('Add a settings page')], chatMode: 'build' }, member));

    expect(seams.plan.mock.calls[0][0].pickSkills).toBe(true);
    expect(seen.some((e) => e.data?.message === 'Using skills: Accessible UI')).toBe(true);

    const props = firstCall();
    expect(toolNames(props)).toContain('use_skill');
    expect(props.teamGuidance).toContain('Skills in your Hub');
    expect(props.teamGuidance).toContain('- Accessible UI: Keyboard and contrast rules. (already loaded)');
    expect(props.teamGuidance).toContain('- strict-lint: Imported lint skill.\n');
  });

  it('skips automatic skill picking when the member attached skills by hand', async () => {
    script(says('done'));

    const attached = { skillIds: ['0d9e8f7a-6b5c-4d3e-9f2a-1b0c9d8e7f6a'] };
    await events(await post({ messages: [ask('Add a settings page')], chatMode: 'build', library: attached }, member));

    expect(seams.plan.mock.calls[0][0].pickSkills).toBe(false);
    expect(toolNames(firstCall())).not.toContain('use_skill');
  });
});

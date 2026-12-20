import * as ai from 'ai';
import * as aiTest from 'ai/test';
import type * as rr from 'react-router';
import { describe, beforeEach, it, expect, vi } from 'vitest';

/*
 * /api/chat without a team database ("solo"): the browser sends its own Hub
 * skills and design system as soloLibrary. The language model is a fake and
 * the router's automatic picks are stubbed so each case decides them.
 */

const seams = vi.hoisted(() => ({ callModel: vi.fn(), plan: vi.fn() }));

vi.mock('~/lib/.server/llm/orchestration/stream-text', () => ({ streamText: seams.callModel }));
vi.mock('~/lib/security', () => ({ withSecurity: <H>(inner: H) => inner }));
vi.mock('~/lib/.server/llm/inference/router', async (orig) => ({ ...(await orig<object>()), planRoute: seams.plan }));

const route = await import('./api.chat');

const MINE = 'a1c2e3f4-5b6d-4e7f-8091-a2b3c4d5e6f7';
const FORMS = 'builtin:skill.forms';

function fakeModel() {
  const tokens = {
    inputTokens: { total: 9, noCache: 9, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 3, reasoning: 0, text: 3 },
  };
  const parts = [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 'p' },
    { type: 'text-delta', id: 'p', delta: 'Ok.' },
    { type: 'text-end', id: 'p' },
    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: tokens },
  ];

  return new aiTest.MockLanguageModelV4({
    doStream: () => Promise.resolve({ stream: ai.simulateReadableStream({ chunks: parts as never[] }) }),
  });
}

function routeModelCallsToFake() {
  const model = fakeModel();

  seams.callModel.mockImplementation(({ options }: { options: Record<string, unknown> }) => {
    const { system: _sys, onToolCallRetry: _retry, ...passThrough } = options;
    return ai.streamText({ ...passThrough, model, prompt: 'probe' } as never);
  });
}

const asks = (said: string) => ({
  id: `msg-${said.length}`,
  role: 'user',
  parts: [{ type: 'text', text: `[Model: claude-sonnet-4-5]\n\n[Provider: Anthropic]\n\n${said}` }],
});

async function post(payload: Record<string, unknown>) {
  const request = new Request('http://studio.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const args = { request, context: { cloudflare: { env: {} } } } as unknown as rr.ActionFunctionArgs;
  const res = await route.action(args);
  await res.text();

  return res;
}

function library(picked: string[] = []) {
  const ownSkill = {
    id: MINE,
    name: 'Changelog',
    description: 'House changelog style.',
    instructions: 'Newest first.',
  };
  return { design: { id: 'builtin:design.editorial' }, skills: [ownSkill, { id: FORMS }], picked };
}

const emptyPlan = { auto: false, task: 'build', main: null, fast: null, skills: [] };

beforeEach(() => {
  vi.clearAllMocks();
  routeModelCallsToFake();
});

describe('solo chat requests', () => {
  it('routes over the solo skills, puts the picks and design into guidance, and exposes use_skill', async () => {
    seams.plan.mockImplementation(({ skills }: { skills: Array<{ id: string; name: string }> }) =>
      Promise.resolve({
        ...emptyPlan,
        skills: skills.filter((s) => s.id === MINE).map((s) => ({ ...s, why: 'fits' })),
      }),
    );

    const res = await post({ messages: [asks('Draft the changelog')], chatMode: 'build', soloLibrary: library() });
    expect(res.status).toBe(200);

    const planArgs = seams.plan.mock.calls[0][0];
    expect(planArgs.pickSkills).toBe(true);
    expect(planArgs.skills.map((s: { id: string }) => s.id)).toEqual([MINE, FORMS]);

    const sent = seams.callModel.mock.calls[0][0];
    const guidance: string = sent.teamGuidance;
    expect(guidance).toContain('<design_system name="Editorial">');
    expect(guidance).toContain('<skill name="Changelog">\nNewest first.');
    expect(guidance).toContain('Skills in your Hub');
    expect(guidance).toContain('- Changelog: House changelog style. (already loaded)');

    const tools = sent.options.tools;
    expect('use_skill' in tools).toBe(true);
    await expect(tools.use_skill.execute({ name: 'CHANGELOG' }, { toolCallId: 'c1', messages: [] })).resolves.toEqual({
      found: true,
      name: 'Changelog',
      instructions: 'Newest first.',
    });
  });

  it('honours hand-picked skills (ignoring unknown ids) and disables automatic picking', async () => {
    seams.plan.mockResolvedValue(emptyPlan);

    await post({ messages: [asks('Go')], chatMode: 'build', soloLibrary: library([MINE, 'unknown-id']) });

    expect(seams.plan.mock.calls[0][0].pickSkills).toBe(false);
    expect(seams.callModel.mock.calls[0][0].teamGuidance).toContain('<skill name="Changelog">');
  });

  it('ignores an oversized or malformed library and still answers', async () => {
    seams.plan.mockResolvedValue(emptyPlan);

    const huge = { skills: [{ id: MINE, name: 'Huge', instructions: 'y'.repeat(25_000) }] };
    const res = await post({ messages: [asks('Hi')], chatMode: 'build', soloLibrary: huge });

    expect(res.ok).toBe(true);
    expect(seams.plan.mock.calls[0][0].skills).toEqual([]);

    const sent = seams.callModel.mock.calls[0][0];
    expect(String(sent.teamGuidance ?? '')).not.toMatch(/<skill/);
    expect(Object.keys(sent.options.tools ?? {})).not.toContain('use_skill');
  });
});

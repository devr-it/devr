import { describe, expect, it } from 'vitest';
import { describeTurn, readChatTurn } from './turn';
import { STARTER_BUILD_FLAG } from '~/lib/common/planning/starterBuild';

const user = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text }],
  ...extra,
});

const post = (body: unknown) =>
  new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('readChatTurn', () => {
  it('answers an invalid body with a non-retryable 400', async () => {
    const response = (await readChatTurn(post({ messages: [] }))) as Response;
    const body = (await response.json()) as { message: string; isRetryable: boolean };

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ message: 'Invalid chat request.', isRetryable: false });
  });

  it('refuses a step count above the limit before any model work', async () => {
    const response = (await readChatTurn(post({ messages: [user('hi')], maxLLMSteps: 100_000 }))) as Response;

    expect(response.status).toBe(400);
  });

  it('drops API keys sent in the body', async () => {
    const turn = await readChatTurn(post({ messages: [user('hi')], apiKeys: { OpenAI: 'from-body' } }));

    expect(turn).not.toBeInstanceOf(Response);
    expect(JSON.stringify((turn as { body: unknown }).body)).not.toContain('from-body');
  });
});

describe('describeTurn', () => {
  const turnFor = (body: Record<string, unknown>) =>
    describeTurn({ messages: [user('Build a todo app')], ...body } as never);

  it('defaults to build mode with web search on and no agent loop', () => {
    const turn = turnFor({});

    expect(turn.chatMode).toBe('build');
    expect(turn.webSearchEnabled).toBe(true);
    expect(turn.agentLoopEnabled).toBe(false);
    expect(turn.agentProgress.status).toBe('inactive');
    expect(turn.brief).toMatchObject({ stack: 'auto' });
  });

  it('runs the agent loop in build mode when Agent Mode is on', () => {
    expect(turnFor({ agentMode: true }).agentLoopEnabled).toBe(true);
    expect(turnFor({ agentMode: true, chatMode: 'discuss' }).agentLoopEnabled).toBe(false);
  });

  it('runs the agent loop for a starter build, only in build mode', () => {
    const starter = { messages: [user('Build a todo app', { metadata: { flags: [STARTER_BUILD_FLAG] } })] };

    expect(turnFor(starter).starterBuild.status).not.toBe('inactive');
    expect(turnFor(starter).agentLoopEnabled).toBe(true);
    expect(turnFor({ ...starter, chatMode: 'discuss' }).starterBuild.status).toBe('inactive');
  });

  it('keeps the web search choice', () => {
    expect(turnFor({ webSearchEnabled: false }).webSearchEnabled).toBe(false);
  });
});

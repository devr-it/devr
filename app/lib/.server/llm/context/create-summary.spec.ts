import type { UIMessage } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  resolveContextProvider: vi.fn(async () => ({ name: 'Anthropic' })),
  languageModel: vi.fn(() => 'model'),
}));

vi.mock('ai', async (original) => ({ ...(await original<typeof import('ai')>()), generateText: mocks.generateText }));
vi.mock('./context-messages', async (original) => ({
  ...(await original<typeof import('./context-messages')>()),
  resolveContextProvider: mocks.resolveContextProvider,
}));
vi.mock('~/lib/.server/models', () => ({ languageModel: mocks.languageModel }));

const { createSummary, messagesSinceSummary, summaryPrompt } = await import('./create-summary');

function message(id: string, role: 'user' | 'assistant', text: string, data: UIMessage['parts'] = []): UIMessage {
  return { id, role, parts: [{ type: 'text', text }, ...data] };
}

describe('messagesSinceSummary', () => {
  const chat = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('keeps everything without a summary', () => {
    expect(messagesSinceSummary(chat, undefined)).toEqual(chat);
  });

  it('keeps the messages after the one the summary was written at', () => {
    expect(messagesSinceSummary(chat, 'b')).toEqual([{ id: 'c' }]);
  });

  it('keeps everything when that message is gone, rather than dropping the first one', () => {
    expect(messagesSinceSummary(chat, 'gone')).toEqual(chat);
  });
});

describe('summaryPrompt', () => {
  it('leaves out the earlier-notes block when there are none', () => {
    const prompt = summaryPrompt(undefined, [message('1', 'user', 'Build a todo app')]);

    expect(prompt).not.toContain('<old_summary>');
    expect(prompt).not.toContain('undefined');
    expect(prompt).toContain('[user] Build a todo app');
  });

  it('includes the earlier notes before the new messages', () => {
    const prompt = summaryPrompt('Old notes', [message('2', 'assistant', 'Done')]);

    expect(prompt.indexOf('Old notes')).toBeLessThan(prompt.indexOf('[assistant] Done'));
  });
});

describe('createSummary', () => {
  beforeEach(() => {
    mocks.generateText.mockReset();
    mocks.generateText.mockResolvedValue({ text: 'New notes', usage: { inputTokens: 3 } });
  });

  it('sends only the messages after the previous summary, with that summary', async () => {
    const onFinish = vi.fn();

    const messages = [
      message('u1', 'user', 'First request'),
      message('a1', 'assistant', 'First reply', [
        { type: 'data-chatSummary', data: { summary: 'Earlier notes', chatId: 'u1' } },
      ]),
      message('u2', 'user', 'Second request'),
    ];

    const text = await createSummary({ messages, onFinish, model: 'fast-model' });

    expect(text).toBe('New notes');
    expect(onFinish).toHaveBeenCalledWith(expect.objectContaining({ text: 'New notes' }));

    const { prompt, system } = mocks.generateText.mock.calls[0][0];
    expect(prompt).toContain('Earlier notes');
    expect(prompt).not.toContain('First request');
    expect(prompt).toContain('First reply');
    expect(prompt).toContain('Second request');
    expect(system).toContain('# Next Actions');
    expect(mocks.languageModel).toHaveBeenCalledWith('Anthropic', 'fast-model', expect.any(Object));
  });
});

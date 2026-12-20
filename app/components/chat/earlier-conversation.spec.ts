import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { withRoutingHeader } from './chat-request';
import { openChatTransport } from './chat-transport';
import { EARLIER_MESSAGE_MAX, EARLIER_TOTAL_MAX, earlierConversation, FIRST_REQUEST_MAX } from './earlier-conversation';
import { createMessage, getMessageText } from '~/lib/common/messages/conversation';
import { prepareSnapshotMessages } from '~/lib/persistence/history/chat-snapshot';

const say = (id: string, role: 'user' | 'assistant', text: string, flags?: string[]) =>
  createMessage({
    id,
    role,
    text: role === 'user' ? withRoutingHeader(text, 'auto', 'Auto') : text,
    flags,
  }) as UIMessage;

const told = (messages: readonly UIMessage[]) => messages.map((message) => [message.role, getMessageText(message)]);

describe('earlierConversation', () => {
  it('keeps what was asked and answered, without files, thinking, hidden hand-offs or routing headers', () => {
    const archived = [
      say('u1', 'user', 'Build a requests app'),
      say(
        'a1',
        'assistant',
        'Setting up.\n<devrArtifact id="imported-files"><devrAction type="file" filePath="a">SECRET</devrAction></devrArtifact>',
      ),
      say('u2', 'user', 'Original request: Build a requests app', ['hidden', 'starter-build']),
      say('a2', 'assistant', '<think>hmm</think>The list screen is ready.'),
      say('a3', 'assistant', ''),
      say('u3', 'user', 'add a comment box'),
    ];

    expect(told(earlierConversation(archived))).toEqual([
      ['user', 'Build a requests app'],
      ['assistant', 'Setting up.'],
      ['assistant', 'The list screen is ready.'],
      ['user', 'add a comment box'],
    ]);
  });

  it('sends nothing when there is no earlier request', () => {
    expect(earlierConversation([])).toEqual([]);
    expect(earlierConversation([say('a', 'assistant', 'hello')])).toEqual([]);
  });

  it('always keeps the first request and then the newest messages that fit', () => {
    const long = 'x'.repeat(EARLIER_MESSAGE_MAX * 2);
    const many = Array.from({ length: 30 }, (_, index) => say(`m${index}`, 'assistant', `${index}:${long}`));
    const out = earlierConversation([say('u', 'user', 'y'.repeat(FIRST_REQUEST_MAX + 5)), ...many]);

    expect(getMessageText(out[0])).toContain('[… shortened]');
    expect(out).toHaveLength(1 + EARLIER_TOTAL_MAX / EARLIER_MESSAGE_MAX);
    expect(getMessageText(out.at(-1)!).startsWith('29:')).toBe(true);
  });
});

describe('a request from a reopened project', () => {
  it('carries the original request ahead of the live messages', async () => {
    const list = [
      say('u1', 'user', 'Build a requests app'),
      say('a1', 'assistant', 'Starter ready.'),
      say('u2', 'user', 'continue'),
    ];

    const { archived, visible } = prepareSnapshotMessages(
      list,
      { chatIndex: 'a1', files: {} },
      { start: 1, end: list.length },
    );

    const sent: { messages: UIMessage[]; files: unknown; trigger: string; id: string }[] = [];

    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response('data: [DONE]\n\n');
    });

    try {
      const transport = openChatTransport({ archived: () => archived, requestBody: () => ({ files: { a: 1 } }) });

      await transport.sendMessages({
        chatId: 'c1',
        messages: visible,
        trigger: 'submit-message',
        messageId: undefined,
        abortSignal: undefined,
      });
    } finally {
      vi.unstubAllGlobals();
    }

    const [body] = sent;
    expect(body).toMatchObject({ id: 'c1', trigger: 'submit-message', files: { a: 1 } });
    expect(told(body.messages)[0]).toEqual(['user', 'Build a requests app']);
    expect(getMessageText(body.messages.at(-1)!)).toContain('continue');
    expect(new Set(body.messages.map(({ id }) => id)).size).toBe(body.messages.length);
  });
});

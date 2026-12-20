import type { UIMessage, UIMessageChunk } from 'ai';
import { describe as group, expect as want, it as check, vi } from 'vitest';
import { createChatUIMessageStream } from './chat-stream';

type Writer = Parameters<Parameters<typeof createChatUIMessageStream>[1]['execute']>[0]['writer'];

async function drain(stream: ReadableStream<UIMessageChunk>) {
  return Array.fromAsync(stream as unknown as AsyncIterable<UIMessageChunk>);
}

function sayHello(writer: Writer, words: string) {
  writer.write({ type: 'text-start', id: 't1' });
  writer.write({ type: 'text-delta', id: 't1', delta: words });
  writer.write({ type: 'text-end', id: 't1' });
  writer.write({ finishReason: 'stop', type: 'finish' });
}

const ask: UIMessage = { id: 'q-1', role: 'user', parts: [{ type: 'text', text: 'weather in Cairo?' }] };

const pendingToolTurn: UIMessage = {
  id: 'a-7',
  role: 'assistant',
  parts: [
    {
      type: 'dynamic-tool',
      toolName: 'lookup_weather',
      toolCallId: 'call-9',
      state: 'output-available',
      input: { city: 'Cairo' },
      output: 'approved by the person',
    },
  ],
};

group('createChatUIMessageStream', () => {
  check('resumes the trailing assistant turn: same id, tool output and follow-up text land in it', async () => {
    const finished = vi.fn();
    const forecast = { celsius: 31, sky: 'clear' };

    const chunks = await drain(
      createChatUIMessageStream([ask, pendingToolTurn], {
        execute: async ({ writer }) => {
          await new Promise<void>((settle) => setTimeout(settle, 0));
          writer.write({ type: 'tool-output-available', toolCallId: 'call-9', output: forecast });
          sayHello(writer, 'It is sunny.');
        },
        onEnd: finished,
      }),
    );

    want(chunks[0]).toStrictEqual({ type: 'start', messageId: 'a-7' });
    want(chunks).toContainEqual({ type: 'tool-output-available', toolCallId: 'call-9', output: forecast });
    want(chunks[chunks.length - 1]).toStrictEqual({ type: 'finish', finishReason: 'stop' });

    want(finished).toHaveBeenCalledOnce();

    const summary = finished.mock.calls[0][0];
    want(summary.isContinuation).toBe(true);
    want(summary.responseMessage.id).toBe('a-7');

    const parts = summary.responseMessage.parts as Array<Record<string, unknown>>;
    want(parts.find((part) => part.type === 'dynamic-tool')).toMatchObject({ toolCallId: 'call-9', output: forecast });
    want(parts.find((part) => part.type === 'text')).toMatchObject({ text: 'It is sunny.', state: 'done' });
  });

  check('opens a brand new assistant message when the conversation ends with the person', async () => {
    const finished = vi.fn();

    const chunks = await drain(
      createChatUIMessageStream([ask], {
        execute({ writer }) {
          sayHello(writer, 'Let me check.');
        },
        onEnd: finished,
      }),
    );

    const opening = chunks[0] as { type: string; messageId: string };
    want(opening.type).toBe('start');
    want(typeof opening.messageId).toBe('string');
    want(opening.messageId).not.toBe('q-1');
    want(opening.messageId.length).toBeGreaterThan(0);

    const summary = finished.mock.calls[0][0];
    want(summary.isContinuation).toBe(false);
    want(summary.responseMessage.id).toBe(opening.messageId);
    want(summary.responseMessage.role).toBe('assistant');
    want(summary.messages).toHaveLength(2);
  });

  check('gives every fresh message its own id and copes with an empty history', async () => {
    const ids = new Set<string>();

    for (let round = 0; round < 3; round++) {
      const chunks = await drain(createChatUIMessageStream([], { execute: ({ writer }) => sayHello(writer, 'hi') }));
      ids.add((chunks[0] as { messageId: string }).messageId);
    }

    want(ids.size).toBe(3);
  });
});

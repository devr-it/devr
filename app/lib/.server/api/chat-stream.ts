import { createUIMessageStream, generateId, type UIMessage } from 'ai';

type StreamOptions = Parameters<typeof createUIMessageStream>[0];

/**
 * Opens the reply stream. When the history already ends on an assistant turn
 * (a tool call the user just approved), the reply reuses that turn's id so the
 * SDK appends to it instead of starting a second assistant bubble.
 */
export function createChatUIMessageStream(messages: UIMessage[], options: StreamOptions) {
  const tail = messages.at(-1);
  const replyId = tail && tail.role === 'assistant' ? tail.id : generateId();
  const runBody = options.execute;

  return createUIMessageStream({
    ...options,
    originalMessages: messages,
    execute(context) {
      context.writer.write({ type: 'start', messageId: replyId });

      return runBody(context);
    },
  });
}

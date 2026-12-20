import type { UIMessage } from 'ai';
import { extractPropertiesFromMessage } from '~/lib/.server/llm/inference/utils';
import { createMessage, getMessageText } from '~/lib/common/messages/conversation';
import { DEFAULT_PROVIDER_NAME } from '~/lib/models/catalog';
import { DEFAULT_MODEL, MODEL_REGEX, PROVIDER_REGEX } from '~/utils/constants';

/*
 * The conversation as the model should see it. Text that only matters to
 * Devr's own screens is removed: the [Model: …] and [Provider: …] routing
 * markers (left in, they would make history depend on which model answered
 * and cost the prompt cache), shown thinking, and lockfile contents.
 */

type ConversationMessage = Omit<UIMessage, 'id'> & { id?: string };

const NOISE: RegExp[] = [
  // Thinking shown in the chat, stored with or without escaped quotes.
  /<div class=\\?"__devrThought__\\?">[\s\S]*?<\/div>/g,
  /<think>[\s\S]*?<\/think>/g,

  // Lockfile contents are large and never worth reading back.
  /<devrAction type="file" filePath="package-lock\.json">[\s\S]*?<\/devrAction>/g,
];

/** A message text without shown thinking and lockfile contents, trimmed. */
export function withoutReplyNoise(text: string): string {
  return NOISE.reduce((current, pattern) => current.replace(pattern, ''), text).trim();
}

const withoutMarkers = (text: string) => text.replace(MODEL_REGEX, '').replace(PROVIDER_REGEX, '');

type TextPart = { type: 'text'; text: string };

const isTextPart = (part: unknown): part is TextPart =>
  (part as { type?: unknown } | null)?.type === 'text' && typeof (part as { text?: unknown }).text === 'string';

function cleanMessage<M extends ConversationMessage>(message: M): M & { content: string } {
  const parts: unknown[] = Array.isArray(message.parts) ? message.parts : [];

  if (parts.length === 0) {
    // A stored message without parts: rebuild it so the SDK conversion can read it.
    const text = getMessageText(message as never);

    const rebuilt = createMessage({
      role: message.role,
      text: withoutReplyNoise(message.role === 'user' ? withoutMarkers(text) : text),
    });

    return { ...message, parts: rebuilt.parts, content: rebuilt.content as string };
  }

  // The markers sit at the start of the person's first text part only.
  const markerIndex = message.role === 'user' ? parts.findIndex(isTextPart) : -1;

  const cleaned = parts.map((part, index) =>
    isTextPart(part)
      ? { ...part, text: withoutReplyNoise(index === markerIndex ? withoutMarkers(part.text) : part.text) }
      : part,
  );

  return {
    ...message,
    parts: cleaned as M['parts'],
    content: cleaned
      .filter(isTextPart)
      .map((part) => part.text)
      .join(''),
  };
}

export interface PreparedConversation<M> {
  messages: Array<M & { content: string }>;

  /** The model the newest user message asked for, unless one was pinned. */
  model: string;
  provider: string;
}

/**
 * Cleans every message and reads the model and service from the newest user
 * message's markers. A model or provider passed in `pinned` wins.
 */
export function prepareConversation<M extends ConversationMessage>(
  messages: readonly M[],
  pinned: { model?: string; provider?: string } = {},
): PreparedConversation<M> {
  const newestUser = [...messages].reverse().find((message) => message.role === 'user');
  const requested = newestUser ? extractPropertiesFromMessage(newestUser as never) : undefined;

  return {
    messages: messages.map(cleanMessage),
    model: pinned.model ?? requested?.model ?? DEFAULT_MODEL,
    provider: pinned.provider ?? requested?.provider ?? DEFAULT_PROVIDER_NAME,
  };
}

import type { UIMessage } from 'ai';
import { withoutRoutingHeader } from './chat-request';
import { createMessage, getMessageText, hasMessageFlag } from '~/lib/common/messages/conversation';

/*
 * A reopened project shows the messages before its last save as archived
 * history, outside the live conversation. The model still has to know them:
 * without them a "continue" after a reload means nothing to it. This turns
 * them into a short text-only version to send in front of the live messages:
 * what was asked and answered, without file contents, tool records, thinking
 * or pictures (the project's files are there to read).
 */

/** The first request says what the project is, so it gets more room than the rest. */
export const FIRST_REQUEST_MAX = 20_000;
export const EARLIER_MESSAGE_MAX = 4_000;

/** Room for everything after the first request; the newest messages win. */
export const EARLIER_TOTAL_MAX = 40_000;

const FILES_BLOCK = /<devrArtifact\b[\s\S]*?(?:<\/devrArtifact>|$)/g;
const THINKING = /<think>[\s\S]*?(?:<\/think>|$)/g;

const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[… shortened]` : text);

function wordsOf(message: UIMessage): string {
  const text = getMessageText(message);

  return message.role === 'user'
    ? withoutRoutingHeader(text).trim()
    : text.replace(FILES_BLOCK, '').replace(THINKING, '').trim();
}

export function earlierConversation(archived: readonly UIMessage[]): UIMessage[] {
  // Hidden messages are Devr's own hand-offs and nudges; they repeat what the person asked.
  const spoken = archived
    .filter((message) => message.role !== 'system' && !hasMessageFlag(message, 'hidden'))
    .map((message) => ({ message, text: wordsOf(message) }))
    .filter(({ text }) => text !== '');

  const firstRequest = spoken.findIndex(({ message }) => message.role === 'user');

  if (firstRequest < 0) {
    return [];
  }

  // Own ids: the live "restored" note reuses the id of the message the save was made at.
  const brief = ({ message, text }: (typeof spoken)[number], max: number) =>
    createMessage({ id: `earlier-${message.id}`, role: message.role, text: shorten(text, max) }) as UIMessage;

  const recent: UIMessage[] = [];
  let room = EARLIER_TOTAL_MAX;

  for (const entry of spoken.slice(firstRequest + 1).reverse()) {
    room -= Math.min(entry.text.length, EARLIER_MESSAGE_MAX);

    if (room < 0) {
      break;
    }

    recent.unshift(brief(entry, EARLIER_MESSAGE_MAX));
  }

  return [brief(spoken[firstRequest], FIRST_REQUEST_MAX), ...recent];
}

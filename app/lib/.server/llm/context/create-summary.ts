import type { UIMessage } from 'ai';
import { type ContextRequest, readContext } from './context-request';
import { SUMMARY_SYSTEM_PROMPT } from './summary-instructions';
import { getFirstTextPart } from '~/lib/common/messages/conversation';

export function messagesSinceSummary<T extends { id: string }>(turns: readonly T[], checkpoint?: string) {
  const cursor = checkpoint ? turns.findIndex((turn) => turn.id === checkpoint) : -1;
  return turns.slice(cursor + 1);
}

function render(previous: string | undefined, turns: readonly { role: string; text: string }[]) {
  const segments: string[] = [];

  if (previous) {
    segments.push('Earlier notes from this conversation:', '<old_summary>', previous, '</old_summary>');
  }

  segments.push('Messages to incorporate:', '<new_chats>');

  for (const { role, text } of turns) {
    segments.push('---', `[${role}] ${text}`, '---');
  }
  segments.push('</new_chats>', 'Write updated notes covering the entire conversation.');

  return segments.join('\n');
}

export function summaryPrompt(previous: string | undefined, messages: readonly UIMessage[]) {
  return render(
    previous,
    messages.map((message) => ({ role: message.role, text: getFirstTextPart(message) })),
  );
}

export async function createSummary(request: ContextRequest) {
  const { ask, summary, transcript } = readContext(request);
  const changes = messagesSinceSummary(transcript, summary?.chatId);

  return ask(SUMMARY_SYSTEM_PROMPT, render(summary?.summary, changes));
}

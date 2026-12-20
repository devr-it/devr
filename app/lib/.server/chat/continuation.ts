import { generateId, type UIMessage } from 'ai';
import { extractPropertiesFromMessage } from '~/lib/.server/llm/inference/utils';
import { createMessage } from '~/lib/common/messages/conversation';
import { CONTINUE_PROMPT } from '~/lib/common/prompts/build-prompt';

/*
 * A reply that stopped at the output limit is continued in a new model call:
 * the partial reply goes into the history and a user message asks the same
 * model to carry on. MAX_RESPONSE_SEGMENTS bounds how often this happens.
 */

const message = (role: 'assistant' | 'user', text: string) =>
  createMessage({ id: generateId(), role, text }) as UIMessage;

/** The two messages that continue a cut-off reply, on the model and service of the newest user message. */
export function continuationMessages(history: readonly UIMessage[], partialReply: string): UIMessage[] {
  const request = history.findLast(({ role }) => role === 'user');
  const { model, provider } = request ? extractPropertiesFromMessage(request) : { model: '', provider: '' };
  const carryOn = [`[Model: ${model}]`, `[Provider: ${provider}]`, CONTINUE_PROMPT].join('\n\n');

  return [message('assistant', partialReply), message('user', carryOn)];
}

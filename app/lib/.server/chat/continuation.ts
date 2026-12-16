import { generateId, type UIMessage } from 'ai';
import { extractPropertiesFromMessage } from '~/lib/.server/llm/utils';
import { CONTINUE_PROMPT } from '~/lib/common/prompts/prompts';
import { createMessage } from '~/lib/persistence/messageMigration';

/*
 * A reply that stopped at the output limit is continued in a new model call:
 * the partial reply goes into the history and a user message asks the same
 * model to carry on. MAX_RESPONSE_SEGMENTS bounds how often this happens.
 */

/** The two messages that continue a cut-off reply, on the model and service of the newest user message. */
export function continuationMessages(history: readonly UIMessage[], partialReply: string): UIMessage[] {
  const newestUser = [...history].reverse().find((message) => message.role === 'user');
  const { model, provider } = newestUser ? extractPropertiesFromMessage(newestUser) : { model: '', provider: '' };

  return [
    createMessage({ id: generateId(), role: 'assistant', text: partialReply }) as UIMessage,
    createMessage({
      id: generateId(),
      role: 'user',
      text: `[Model: ${model}]\n\n[Provider: ${provider}]\n\n${CONTINUE_PROMPT}`,
    }) as UIMessage,
  ];
}

import type { UIMessage } from 'ai';
import { extractPropertiesFromMessage, simplifyDevrActions } from '~/lib/.server/llm/inference/utils';
import { resolveProvider, findModel, providerModels } from '~/lib/.server/models';
import { createMessage, getMessageText } from '~/lib/common/messages/conversation';
import { DEFAULT_PROVIDER_NAME } from '~/lib/models/catalog';
import { DEFAULT_MODEL } from '~/utils/constants';

function compact(message: UIMessage): UIMessage {
  if (message.role !== 'assistant') {
    return message;
  }

  const text = simplifyDevrActions(getMessageText(message)).replace(/<think>[\s\S]*?<\/think>/g, '');

  return createMessage({ role: 'assistant', id: message.id, text }) as UIMessage;
}

export function prepareContextMessages(source: UIMessage[]) {
  const prompt = source.findLast((message) => message.role === 'user');
  const selection = prompt && extractPropertiesFromMessage(prompt);

  return {
    currentProvider: selection?.provider ?? DEFAULT_PROVIDER_NAME,
    currentModel: selection?.model ?? DEFAULT_MODEL,
    processedMessages: source.map(compact),
  };
}

export async function resolveContextProvider(
  provider: string,
  model: string,
  access: Parameters<typeof providerModels>[1],
  log: { warn(text: string): void },
) {
  const { name } = resolveProvider(provider);

  if (await findModel(name, model, access)) {
    return { name, model };
  }

  const [first] = await providerModels(name, access);

  if (!first) {
    throw new Error(`Provider ${name} offers no models.`);
  }

  log.warn(`Model "${model}" is not offered by ${name}; using its first model, ${first.name}.`);

  return { name, model: first.name };
}

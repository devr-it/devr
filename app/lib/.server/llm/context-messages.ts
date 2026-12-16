import type { UIMessage as ChatMessage } from 'ai';
import { extractPropertiesFromMessage as readModelChoice, simplifyDevrActions as shrinkActions } from './utils';
import { findModel, providerModels, resolveProvider } from '~/lib/.server/models';
import { DEFAULT_PROVIDER_NAME as FALLBACK_PROVIDER } from '~/lib/models/catalog';
import { createMessage as buildMessage, getMessageText as textOf } from '~/lib/persistence/messageMigration';
import type { IProviderSetting as ProviderSetting } from '~/types/model';
import { DEFAULT_MODEL as FALLBACK_MODEL } from '~/utils/constants';
import type { createScopedLogger as Logger } from '~/utils/logger';

/** Only the first reasoning block of a reply is dropped, as before. */
const REASONING_BLOCK = /<think>.*?<\/think>/s;

/**
 * Readies a conversation for the context-selection and summary calls:
 * assistant replies lose their reasoning and full action bodies, and the
 * model/provider chosen in the latest user message is reported back.
 */
export function prepareContextMessages(messages: ChatMessage[]) {
  const choice = { model: FALLBACK_MODEL, provider: FALLBACK_PROVIDER as string };

  const processedMessages = messages.map((entry): ChatMessage => {
    switch (entry.role) {
      case 'user': {
        const picked = readModelChoice(entry);
        choice.model = picked.model;
        choice.provider = picked.provider;

        return entry;
      }

      case 'assistant': {
        const text = shrinkActions(textOf(entry)).replace(REASONING_BLOCK, '');

        /*
         * Rebuilt so the text sits in `parts` as well as `content`:
         * convertToModelMessages reads `parts` and throws when it is missing.
         */
        return buildMessage({ id: entry.id, role: 'assistant', text }) as ChatMessage;
      }

      default:
        return entry;
    }
  });

  return { processedMessages, currentModel: choice.model, currentProvider: choice.provider };
}

type LookupOptions = {
  serverEnv?: Env;
  apiKeys?: { [provider: string]: string };
  providerSettings?: { [provider: string]: ProviderSetting };
};

/**
 * The provider to use for the helper calls. When it does not list the chosen
 * model a warning names the first model it does offer; no models at all is an error.
 */
export async function resolveContextProvider(
  providerName: string,
  modelName: string,
  options: LookupOptions,
  logger: ReturnType<typeof Logger>,
) {
  const provider = resolveProvider(providerName);
  const known = await findModel(provider.name, modelName, options);

  if (known) {
    return provider;
  }

  const offered = await providerModels(provider.name, options);
  const first = offered[0];

  if (!first) {
    throw new Error(`Provider ${provider.name} offers no models.`);
  }

  logger.warn(`Model "${modelName}" is not offered by ${provider.name}; using its first model, ${first.name}.`);

  return provider;
}

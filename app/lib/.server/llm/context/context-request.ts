import { generateText, type UIMessage } from 'ai';
import { prepareContextMessages, resolveContextProvider } from './context-messages';
import { extractCurrentContext } from '~/lib/.server/llm/inference/utils';
import { languageModel } from '~/lib/.server/models';
import { getFirstTextPart } from '~/lib/common/messages/conversation';
import type { IProviderSetting } from '~/types/model';
import { createScopedLogger } from '~/utils/logger';

const log = createScopedLogger('context');
export interface ContextRequest {
  messages: UIMessage[];
  env?: Env;
  apiKeys?: Record<string, string>;
  providerSettings?: Record<string, IProviderSetting>;
  model?: string;
  promptId?: string;
  contextOptimization?: boolean;
  onFinish?(response: Awaited<ReturnType<typeof generateText>>): void;
}

/** Preserve annotations before stripping tool output from the model-facing transcript. */
export function readContext(request: ContextRequest) {
  const { summary, codeContext } = extractCurrentContext(request.messages);
  const { currentModel, currentProvider, processedMessages } = prepareContextMessages(request.messages);
  const latest = processedMessages.findLast((entry) => entry.role === 'user');

  return {
    summary: summary?.type === 'chatSummary' ? summary : undefined,
    paths: codeContext?.type === 'codeContext' ? codeContext.files : [],
    question: latest && getFirstTextPart(latest),
    transcript: processedMessages.map(({ id, role, ...rest }) => ({ id, role, text: getFirstTextPart(rest) })),
    async ask(system: string, prompt: string) {
      const access = { serverEnv: request.env, apiKeys: request.apiKeys, providerSettings: request.providerSettings };
      const requested = request.model ?? currentModel;
      const selected = await resolveContextProvider(currentProvider, requested, access, log);

      const response = await generateText({
        model: languageModel(selected.name, selected.model ?? requested, access),
        system,
        prompt,
        reasoning: 'none',
      });
      request.onFinish?.(response);

      return response.text;
    },
  };
}

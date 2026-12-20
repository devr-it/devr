import type { ModelMessage } from 'ai';
import { relaxToolChoice } from './tool-choice';
import { markMessages, type CacheStrategy } from '~/lib/.server/llm/prompts/prompt-cache';

/*
 * Wraps the caller's prepareStep for prompt caching. Each later step moves the
 * newest-message breakpoint to that step's last message, so the next step
 * reads everything before it from the cache. For Claude, the agent's per-step
 * guidance goes after the conversation as a short-lived system message instead
 * of changing the system prompt, which would re-write the whole conversation
 * to the cache on every step.
 */

export interface StepInput {
  stepNumber: number;
  messages: ModelMessage[];
  [key: string]: unknown;
}

export type StepSettings = Record<string, unknown> & { messages?: ModelMessage[]; toolChoice?: unknown };

/** What the caller's prepareStep may return: step settings plus optional guidance text. */
export type ForwardedStepSettings = StepSettings & { stepGuidance?: string; instructions?: unknown };

export interface StepPreparationOptions {
  forward?: (step: StepInput) => ForwardedStepSettings | undefined | Promise<ForwardedStepSettings | undefined>;
  strategy: CacheStrategy;

  /** Where the stable history ends in the first step's messages. */
  historyIndex: number;
  modelName: string;
  onStepStart?: () => void;
}

export function cachedStepPreparation(options: StepPreparationOptions) {
  return async (step: StepInput): Promise<StepSettings> => {
    options.onStepStart?.();

    const { stepGuidance, ...forwarded } = (await options.forward?.(step)) ?? {};
    const settings = relaxToolChoice(forwarded as StepSettings, options.modelName);

    // The first step's messages were marked when the request was built.
    const messages =
      step.stepNumber === 0
        ? settings.messages
        : markMessages(settings.messages ?? step.messages, options.strategy, options.historyIndex);

    if (stepGuidance && options.strategy === 'anthropic') {
      const { instructions: _replacedByGuidance, ...rest } = settings;

      return {
        ...rest,
        messages: [
          ...(messages ?? step.messages),
          {
            role: 'system',
            content: stepGuidance,
            providerOptions: { anthropic: { clearAt: 'next_user_message' } },
          } as ModelMessage,
        ],
      };
    }

    return messages ? { ...settings, messages } : settings;
  };
}

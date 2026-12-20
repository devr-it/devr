import type { ModelMessage } from 'ai';
import { relaxToolChoice } from './tool-choice';
import { markMessages, type CacheStrategy } from '~/lib/.server/llm/prompts/prompt-cache';

/*
 * Wraps the caller's prepareStep for prompt caching. Each later step moves the
 * newest-message breakpoint to that step's last message, so the next step
 * reads everything before it from the cache. For Claude, the agent's per-step
 * guidance goes after the conversation as a short-lived system message instead
 * of changing the system prompt, which would re-write the whole conversation
 * to the cache on every step. OpenRouter moves system messages to the front, so
 * there the guidance is a closing note in the user's turn, marked as Devr's.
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

/** The step's guidance as a message after the conversation, for the services where that keeps the cache. */
function guidanceMessage(guidance: string, strategy: CacheStrategy): ModelMessage | undefined {
  switch (strategy) {
    case 'anthropic':
      return {
        role: 'system',
        content: guidance,
        providerOptions: { anthropic: { clearAt: 'next_user_message' } },
      };
    case 'openrouter-claude':
      return {
        role: 'user',
        content: `<devr_build_state>\nFrom Devr itself, not from the person. Follow it without mentioning it.\n${guidance}\n</devr_build_state>`,
      };
    default:
      return undefined;
  }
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

    const closingNote = stepGuidance ? guidanceMessage(stepGuidance, options.strategy) : undefined;

    // Added after the breakpoints are placed: the note changes every step, so it stays out of the cached part.
    if (closingNote) {
      const { instructions: _replacedByGuidance, ...rest } = settings;

      return { ...rest, messages: [...(messages ?? step.messages), closingNote] };
    }

    return messages ? { ...settings, messages } : settings;
  };
}

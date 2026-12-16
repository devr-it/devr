import { PROVIDER_COMPLETION_LIMITS, isReasoningModel } from './constants';
import type { ModelInfo } from '~/lib/models/types';

/*
 * Per-model settings for one model call: how long a reply may be and which
 * sampling options a reasoning model refuses.
 */

/** Used when neither the model nor its service states a reply length. */
export const FALLBACK_COMPLETION_TOKENS = 16_384;

/** The longest reply to ask for: the model's own limit, else its service's default, else a safe fallback. */
export function completionTokenLimit(model: Pick<ModelInfo, 'provider' | 'maxCompletionTokens'>): number {
  if (model.maxCompletionTokens && model.maxCompletionTokens > 0) {
    return model.maxCompletionTokens;
  }

  return PROVIDER_COMPLETION_LIMITS[model.provider] ?? FALLBACK_COMPLETION_TOKENS;
}

/** Sampling options reasoning models reject. */
const SAMPLING_OPTIONS = new Set([
  'temperature',
  'topP',
  'presencePenalty',
  'frequencyPenalty',
  'logprobs',
  'topLogprobs',
  'logitBias',
]);

/** Call settings for this model: reasoning models lose the sampling options they reject and run at temperature 1. */
export function modelCallSettings<T extends Record<string, unknown>>(
  modelName: string,
  options: T,
): { reasoning: boolean; options: T; temperature?: number } {
  if (!isReasoningModel(modelName)) {
    return { reasoning: false, options };
  }

  const kept = Object.fromEntries(Object.entries(options).filter(([key]) => !SAMPLING_OPTIONS.has(key))) as T;

  return { reasoning: true, options: kept, temperature: 1 };
}

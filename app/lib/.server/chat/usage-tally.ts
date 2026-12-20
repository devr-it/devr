import type { LanguageModelUsage } from 'ai';
import { cacheUsage } from '~/lib/.server/llm/prompts/prompt-cache';

/*
 * Token totals for one chat request, across the side calls (summary, file
 * choice) and the main model call. Sent to the chat as the data-usage part.
 */

export interface UsageTotals {
  completionTokens: number;
  promptTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export function createUsageTally() {
  const totals: UsageTotals = {
    completionTokens: 0,
    promptTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };

  return {
    /** Adds one call. Cache reads and writes are counted for the main call only. */
    add(usage: Partial<LanguageModelUsage> | undefined, { withCache = false } = {}) {
      if (!usage) {
        return;
      }

      totals.completionTokens += usage.outputTokens || 0;
      totals.promptTokens += usage.inputTokens || 0;
      totals.totalTokens += usage.totalTokens || 0;

      if (withCache) {
        const cached = cacheUsage(usage);
        totals.cacheReadTokens += cached.cacheReadTokens;
        totals.cacheWriteTokens += cached.cacheWriteTokens;
      }
    },

    totals: (): UsageTotals => ({ ...totals }),
  };
}

export type UsageTally = ReturnType<typeof createUsageTally>;

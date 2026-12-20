import type { LanguageModelUsage } from 'ai';
import { cacheUsage } from '~/lib/.server/llm/prompts/prompt-cache';
import type { UsageRecord } from '~/lib/.server/team/ai-usage';
import { callCost, type TokenCounts } from '~/lib/team/model-prices';

/*
 * Counts what one chat request spends, call by call: the dollars shown in the
 * chat, the rows written to ai_usage, and the stop condition that pauses a
 * build once it passes the per-build limit. Never sees prompt content.
 */

export function tokensFrom(usage: Partial<LanguageModelUsage> | undefined): TokenCounts {
  const counts = cacheUsage(usage);

  return {
    input: counts.inputTokens,
    output: counts.outputTokens,
    cacheRead: counts.cacheReadTokens,
    cacheWrite: counts.cacheWriteTokens,
  };
}

/** A metered call waiting to be written: its usage row, and its charge (see flushMeteredUsage). */
export interface PendingUsage extends UsageRecord {
  /** Names the call, so a charge that is tried twice is made once. */
  id: string;

  /** Its usage row is written; only the charge is left. */
  saved?: boolean;

  /** It was handed to the edition; only the usage row is left. */
  charged?: boolean;
}

export interface SpendMeterOptions {
  /** The model and service doing the main work of this request. */
  provider: string;
  model: string;

  /** What this build had already cost before this request. */
  priorUsd: number;

  /** The per-build soft limit; null for none. */
  perBuildUsd: number | null;
  userId: string | null;
  project: string | null;

  /** The main model runs in fast mode (premium price). */
  fast?: boolean;

  /** Devr Cloud: turns a cost into the units the chat shows instead of dollars. */
  units?: ((costUsd: number) => number) | null;
}

export function createSpendMeter(options: SpendMeterOptions) {
  const records: PendingUsage[] = [];

  // Finished steps already added one by one, so the stop conditions do not count them again.
  const counted = new WeakSet<object>();

  let requestUsd = 0;
  let priced = false;
  let unpricedTokens = 0;

  const add = (
    task: string,
    usage: Partial<LanguageModelUsage> | undefined,
    call: { provider?: string; model?: string } = {},
  ) => {
    const provider = call.provider ?? options.provider;
    const model = call.model ?? options.model;
    const tokens = tokensFrom(usage);

    if (usage) {
      counted.add(usage);
    }

    if (tokens.input + tokens.output === 0) {
      return;
    }

    const fast = Boolean(options.fast) && provider === options.provider && model === options.model;
    const usd = callCost(provider, model, tokens, { fast });

    if (usd === null) {
      unpricedTokens += tokens.input + tokens.output;
    } else {
      requestUsd += usd;
      priced = true;
    }

    records.push({
      id: crypto.randomUUID(),
      userId: options.userId,
      project: options.project,
      provider,
      model,
      task,
      tokens,
      ...(fast ? { fast } : {}),
    });
  };

  /** Dollars the main model's finished steps have used, not yet added through `add`. */
  const stepsUsd = (steps: readonly { usage?: Partial<LanguageModelUsage> }[]) =>
    steps.reduce(
      (sum, step) =>
        sum +
        (step.usage && counted.has(step.usage)
          ? 0
          : (callCost(options.provider, options.model, tokensFrom(step.usage), { fast: options.fast }) ?? 0)),
      0,
    );

  return {
    add,

    /** Build spend so far, this request included. */
    buildUsd: () => options.priorUsd + requestUsd,

    /** Fields added to this request's data-usage part. */
    usageFields: () => ({
      ...(priced ? { usd: Math.round(requestUsd * 1e6) / 1e6 } : {}),
      ...(priced && options.units ? { units: Math.round(options.units(requestUsd) * 100) / 100 } : {}),
      ...(unpricedTokens > 0 ? { unpricedTokens } : {}),
    }),

    /** Dollars this request has cost so far, including the main model's finished steps not yet added. */
    requestUsdWith: (steps: readonly { usage?: Partial<LanguageModelUsage> }[]) => requestUsd + stepsUsd(steps),

    /** True once the build has passed its per-build limit. */
    overBuildLimit: () => options.perBuildUsd !== null && options.priorUsd + requestUsd >= options.perBuildUsd,

    /** Stop condition for streamText: ends the request after the step that passes the limit. */
    stopAtBuildLimit: ({ steps }: { steps: readonly { usage?: Partial<LanguageModelUsage> }[] }) =>
      options.perBuildUsd !== null && options.priorUsd + requestUsd + stepsUsd(steps) >= options.perBuildUsd,

    /** The rows not yet written, cleared; hand the ones that could not be written back with `restore`. */
    take: () => records.splice(0, records.length),

    /** Puts rows back that could not be written, for the next flush. */
    restore: (rows: readonly PendingUsage[]) => {
      records.unshift(...rows);
    },
  };
}

export type SpendMeter = ReturnType<typeof createSpendMeter>;

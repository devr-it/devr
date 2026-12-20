import type { LanguageModelUsage, ModelMessage, SystemModelMessage } from 'ai';
import { createScopedLogger } from '~/utils/logger';

/*
 * Prompt caching across providers.
 *
 * Caching is a prefix match: tools, then system, then messages. Anything that
 * changes early in that order makes everything after it uncached. So the
 * prompt is assembled in order of stability:
 *
 *   tools        sorted by name, so the order never shifts
 *   system 1     the stable core (Devr's rules)        ← breakpoint 1
 *   system 2     long-lived context (team library, project
 *                memory, file context, chat summary)        ← breakpoint 2
 *   system 3     volatile: today's date and local time, fixed for the turn
 *   messages     … history end                              ← breakpoint 3
 *                … newest message of this step              ← breakpoint 4
 *                per-step agent guidance (see step-preparation.ts)
 *
 * Anthropic (direct) and Claude through OpenRouter take explicit breakpoints
 * (at most 4 per request). OpenAI and other OpenRouter models cache stable
 * prefixes automatically; for OpenAI a prompt_cache_key keeps requests with
 * the same prefix on the same cache.
 *
 * The date sits in its own system block after the cached ones rather than in
 * the newest user message: a block added to a message and dropped on the next
 * turn would be a history edit, which costs the cache from that point and
 * drops Claude's earlier thinking.
 */

const logger = createScopedLogger('prompt-cache');

export type CacheStrategy = 'anthropic' | 'openrouter-claude' | 'openai' | 'automatic' | 'none';

export function cacheStrategy(providerName: string, modelId: string): CacheStrategy {
  if (providerName === 'Anthropic') {
    return 'anthropic';
  }

  if (providerName === 'OpenRouter') {
    return modelId.startsWith('anthropic/') ? 'openrouter-claude' : 'automatic';
  }

  if (providerName === 'OpenAI') {
    return 'openai';
  }

  return 'none';
}

/** True when the strategy takes explicit breakpoints. */
export function usesBreakpoints(strategy: CacheStrategy) {
  return strategy === 'anthropic' || strategy === 'openrouter-claude';
}

const EPHEMERAL = { type: 'ephemeral' } as const;

/** The provider option key that carries cache_control for each strategy. */
function markerKey(strategy: CacheStrategy): 'anthropic' | 'openrouter' | null {
  if (strategy === 'anthropic') {
    return 'anthropic';
  }

  if (strategy === 'openrouter-claude') {
    return 'openrouter';
  }

  return null;
}

type WithProviderOptions = { providerOptions?: Record<string, Record<string, unknown>> };

function withMarker<T extends WithProviderOptions>(item: T, strategy: CacheStrategy): T {
  const key = markerKey(strategy);

  if (!key) {
    return item;
  }

  return {
    ...item,
    providerOptions: {
      ...item.providerOptions,
      [key]: { ...item.providerOptions?.[key], cacheControl: EPHEMERAL },
    },
  };
}

function withoutMarker<T extends WithProviderOptions>(item: T, strategy: CacheStrategy): T {
  const key = markerKey(strategy);
  const options = key ? item.providerOptions?.[key] : undefined;

  if (!key || !options || !('cacheControl' in options)) {
    return item;
  }

  const { cacheControl: _dropped, ...rest } = options;
  const providerOptions = { ...item.providerOptions, [key]: rest };

  if (Object.keys(rest).length === 0) {
    delete providerOptions[key];
  }

  return { ...item, providerOptions: Object.keys(providerOptions).length ? providerOptions : undefined };
}

export function hasMarker(item: WithProviderOptions | undefined): boolean {
  const options = item?.providerOptions;
  return Boolean(options?.anthropic?.cacheControl || options?.openrouter?.cacheControl);
}

export interface PromptSections {
  /** The same for every request of this kind: Devr's rules and instructions. */
  stable: string;

  /** Changes rarely: team library, project memory, chosen files, chat summary. */
  context?: string;

  /** Changes often: today's date and time. Always after the cached parts. */
  volatile?: string;
}

/** The system instructions, stable first, with breakpoints after the stable and context blocks. */
export function buildInstructions(sections: PromptSections, strategy: CacheStrategy): SystemModelMessage[] {
  const blocks: SystemModelMessage[] = [];
  const block = (content: string) => ({ role: 'system', content }) as SystemModelMessage & WithProviderOptions;

  if (sections.stable.trim()) {
    blocks.push(withMarker(block(sections.stable), strategy));
  }

  if (sections.context?.trim()) {
    blocks.push(withMarker(block(sections.context), strategy));
  }

  if (sections.volatile?.trim()) {
    blocks.push({ role: 'system', content: sections.volatile });
  }

  return blocks;
}

/** Index of the last message before the newest user message: where the stable history ends. */
export function historyEnd(messages: ModelMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'user') {
      return index - 1;
    }
  }

  return -1;
}

type ToolMessage = Extract<ModelMessage, { role: 'tool' }>;

/**
 * One breakpoint on a message. OpenRouter copies a tool message's marker to
 * every result in it, so several calls made at once would go past Claude's
 * 4-breakpoint limit (a 400); there only the last result is marked.
 */
function markMessage(message: ModelMessage, strategy: CacheStrategy): ModelMessage {
  if (strategy !== 'openrouter-claude' || message.role !== 'tool') {
    return withMarker(message as ModelMessage & WithProviderOptions, strategy) as ModelMessage;
  }

  const last = message.content.findLastIndex((part) => part.type === 'tool-result');

  const content = message.content.map((part, index) =>
    index === last ? withMarker(part as typeof part & WithProviderOptions, strategy) : part,
  ) as ToolMessage['content'];

  return { ...message, content };
}

/** Takes this module's markers off a message and, for tool results, off each result. */
function unmarkMessage(message: ModelMessage, strategy: CacheStrategy): ModelMessage {
  const cleared = withoutMarker(message as ModelMessage & WithProviderOptions, strategy) as ModelMessage;

  if (cleared.role !== 'tool' || !cleared.content.some((part) => hasMarker(part as WithProviderOptions))) {
    return cleared;
  }

  const content = cleared.content.map((part) =>
    withoutMarker(part as typeof part & WithProviderOptions, strategy),
  ) as ToolMessage['content'];

  return { ...cleared, content };
}

/**
 * Message breakpoints: one where the history ends and one on the newest
 * message. Older markers this module placed are removed, so a multi-step agent
 * request never goes past the 4-breakpoint limit.
 */
export function markMessages(
  messages: ModelMessage[],
  strategy: CacheStrategy,
  historyIndex = historyEnd(messages),
): ModelMessage[] {
  if (!usesBreakpoints(strategy) || messages.length === 0) {
    return messages;
  }

  const last = messages.length - 1;

  return messages.map((message, index) => {
    const cleared = unmarkMessage(message, strategy);
    return index === last || index === historyIndex ? markMessage(cleared, strategy) : cleared;
  });
}

/** Tools sorted by name: the tool list renders first, so its order must never change. */
export function sortTools<T extends Record<string, unknown>>(tools: T | undefined): T | undefined {
  if (!tools) {
    return tools;
  }

  return Object.fromEntries(Object.entries(tools).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) as T;
}

/** FNV-1a: a short, stable key for prompt_cache_key (not a security hash). */
export function stableKey(text: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(36);
}

/** Request-level provider options for caching (OpenAI's prompt_cache_key). */
export function cacheProviderOptions(
  strategy: CacheStrategy,
  stablePrefix: string,
  scope: string,
): Record<string, Record<string, string>> | undefined {
  if (strategy === 'openai') {
    return { openai: { promptCacheKey: `devr-${scope}-${stableKey(stablePrefix)}` } };
  }

  return undefined;
}

/** Merges provider options one provider key deep, so routing options and cache options both survive. */
export function mergeProviderOptions(
  ...sources: (Record<string, Record<string, unknown>> | undefined)[]
): Record<string, Record<string, unknown>> | undefined {
  const merged: Record<string, Record<string, unknown>> = {};

  for (const source of sources) {
    for (const [key, value] of Object.entries(source ?? {})) {
      merged[key] = { ...merged[key], ...value };
    }
  }

  return Object.keys(merged).length ? merged : undefined;
}

export interface CacheUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

export function cacheUsage(usage: Partial<LanguageModelUsage> | undefined): CacheUsage {
  return {
    inputTokens: usage?.inputTokens ?? 0,
    cacheReadTokens: usage?.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage?.inputTokenDetails?.cacheWriteTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
  };
}

/** One server log line per model call: token counts only, never content. */
export function logCacheUsage(label: string, usage: Partial<LanguageModelUsage> | undefined) {
  const counts = cacheUsage(usage);
  const share = counts.inputTokens > 0 ? Math.round((counts.cacheReadTokens / counts.inputTokens) * 100) : 0;

  logger.info(
    `[cache] ${label} input=${counts.inputTokens} cache_read=${counts.cacheReadTokens} cache_write=${counts.cacheWriteTokens} output=${counts.outputTokens} hit=${share}%`,
  );

  return counts;
}

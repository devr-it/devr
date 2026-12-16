/*
 * What each model costs, in US dollars per million tokens, and the math that
 * turns a model call's token counts into dollars. Shared by the server (usage
 * records, budgets) and the chat ("This build so far: $0.84").
 *
 * Prices are only ever taken from this table or from a provider's own model
 * list (OpenRouter publishes prices with its list). A model with no known
 * price is "unknown": Devr shows its tokens and never guesses a dollar
 * figure for it.
 */

export interface ModelPrice {
  /** Fresh input tokens. */
  input: number;
  output: number;

  /** Writing a prompt to the cache (5-minute lifetime). */
  cacheWrite: number;

  /** Reading a cached prompt. */
  cacheRead: number;
}

/** Anthropic list prices. Cache writes cost 1.25x input; reads 0.1x input unless listed. */
const ANTHROPIC_BASE: Record<string, { input: number; output: number; cacheRead?: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

export const CACHE_WRITE_MULTIPLIER = 1.25;
export const CACHE_READ_MULTIPLIER = 0.1;

function round(value: number) {
  return Math.round(value * 1e6) / 1e6;
}

export const ANTHROPIC_PRICES: Record<string, ModelPrice> = Object.fromEntries(
  Object.entries(ANTHROPIC_BASE).map(([id, base]) => [
    id,
    {
      input: base.input,
      output: base.output,
      cacheWrite: round(base.input * CACHE_WRITE_MULTIPLIER),
      cacheRead: base.cacheRead ?? round(base.input * CACHE_READ_MULTIPLIER),
    },
  ]),
);

/** "claude-haiku-4-5-20251001" → "claude-haiku-4-5". */
export function anthropicBaseId(model: string): string {
  return model.replace(/-\d{8}$/, '');
}

/*
 * Prices read from a provider's live model list (OpenRouter), keyed by
 * "Provider:model". Filled when the list is loaded; empty until then.
 */
const listed = new Map<string, ModelPrice>();

/** Records prices a provider published with its model list. */
export function registerModelPrices(provider: string, prices: Record<string, ModelPrice>) {
  for (const [model, price] of Object.entries(prices)) {
    listed.set(`${provider}:${model}`, price);
  }
}

/** Test hook. */
export function clearRegisteredPrices() {
  listed.clear();
}

/**
 * Per-token price strings from OpenRouter's model list → per-million prices.
 * Returns null when the list carries no usable price. Cache prices default to
 * the input price when the list does not give one (no discount assumed).
 */
export function priceFromPerToken(pricing: {
  prompt?: unknown;
  completion?: unknown;
  input_cache_read?: unknown;
  input_cache_write?: unknown;
}): ModelPrice | null {
  const perMillion = (value: unknown) => {
    const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
    return Number.isFinite(number) && number >= 0 ? round(number * 1_000_000) : undefined;
  };

  const input = perMillion(pricing.prompt);
  const output = perMillion(pricing.completion);

  if (input === undefined || output === undefined) {
    return null;
  }

  return {
    input,
    output,
    cacheRead: perMillion(pricing.input_cache_read) ?? input,
    cacheWrite: perMillion(pricing.input_cache_write) ?? input,
  };
}

/** The price of a model on a service, or null when unknown. */
export function priceFor(provider: string | undefined, model: string | undefined): ModelPrice | null {
  if (!provider || !model) {
    return null;
  }

  const fromList = listed.get(`${provider}:${model}`);

  if (fromList) {
    return fromList;
  }

  if (provider === 'Anthropic') {
    return ANTHROPIC_PRICES[anthropicBaseId(model)] ?? null;
  }

  return null;
}

/**
 * Token counts for one model call. `input` is the total input, cache reads
 * and writes included (as the AI SDK reports it).
 */
export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Dollars for one call at `price`. */
export function costUsd(price: ModelPrice, tokens: TokenCounts): number {
  const cacheRead = count(tokens.cacheRead);
  const cacheWrite = count(tokens.cacheWrite);
  const fresh = Math.max(0, count(tokens.input) - cacheRead - cacheWrite);

  const usd =
    (fresh * price.input +
      cacheRead * price.cacheRead +
      cacheWrite * price.cacheWrite +
      count(tokens.output) * price.output) /
    1_000_000;

  return round(usd);
}

/*
 * Fast mode: the same model writing about 2.5x faster at a premium price.
 * Anthropic direct only, opt-in per person ("Faster builds" in Settings).
 */
const FAST_MODE_MULTIPLIERS: Record<string, number> = { 'claude-opus-5-5': 2 };

/** The price multiplier for fast mode on this model, or null when the model has no fast mode. */
export function fastModeMultiplier(provider: string | undefined, model: string | undefined): number | null {
  return provider === 'Anthropic' && model ? (FAST_MODE_MULTIPLIERS[anthropicBaseId(model)] ?? null) : null;
}

/** "$8 / $40" per million tokens: what fast mode costs for a model (or at `override`x), for the settings page. */
export function fastModePriceLabel(model: string, override?: number): string | null {
  const multiplier = override ?? fastModeMultiplier('Anthropic', model);
  const base = ANTHROPIC_BASE[anthropicBaseId(model)];

  return multiplier && base ? `$${base.input * multiplier} / $${base.output * multiplier}` : null;
}

/** Dollars for one call, or null when the model's price is unknown. */
export function callCost(
  provider: string | undefined,
  model: string | undefined,
  tokens: TokenCounts,
  options: { fast?: boolean } = {},
): number | null {
  const price = priceFor(provider, model);

  if (!price) {
    return null;
  }

  const multiplier = options.fast ? (fastModeMultiplier(provider, model) ?? 1) : 1;

  return round(costUsd(price, tokens) * multiplier);
}

/** Share of input tokens read from the cache, 0–100. */
export function cacheReusePercent(input: number, cacheRead: number): number {
  return input > 0 ? Math.round((Math.min(cacheRead, input) / input) * 100) : 0;
}

/** "$0.84", "$12.40", "<$0.01". */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) {
    return '<$0.01';
  }

  return `$${usd.toFixed(2)}`;
}

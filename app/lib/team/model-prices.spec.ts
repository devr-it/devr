import { afterEach, describe, expect, it } from 'vitest';
import { MODEL_FAMILIES } from './model-catalog';
import {
  ANTHROPIC_PRICES,
  callCost,
  cacheReusePercent,
  clearRegisteredPrices,
  costUsd,
  formatUsd,
  priceFor,
  priceFromPerToken,
  registerModelPrices,
} from './model-prices';
import { PROVIDER_METADATA } from '~/lib/models/catalog';

afterEach(() => clearRegisteredPrices());

describe('price table', () => {
  it('has the listed Anthropic prices, cache writes at 1.25x input and reads at 0.1x unless listed', () => {
    expect(ANTHROPIC_PRICES['claude-opus-5-5']).toEqual({ input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 });
    expect(ANTHROPIC_PRICES['claude-sonnet-5-5']).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 });
    expect(ANTHROPIC_PRICES['claude-haiku-5-5']).toEqual({
      input: 0.1,
      output: 0.5,
      cacheWrite: 0.125,
      cacheRead: 0.01,
    });
    expect(ANTHROPIC_PRICES['claude-opus-4-8']).toEqual({ input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 });
    expect(ANTHROPIC_PRICES['claude-sonnet-4-6']).toEqual({ input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 });
    expect(ANTHROPIC_PRICES['claude-haiku-4-5']).toEqual({ input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 });
  });

  it('matches dated Anthropic ids to their base price', () => {
    expect(priceFor('Anthropic', 'claude-haiku-4-5-20251001')).toEqual(ANTHROPIC_PRICES['claude-haiku-4-5']);
  });

  it('never invents a price for an unknown model or service', () => {
    expect(priceFor('Anthropic', 'claude-3-opus-20240229')).toBeNull();
    expect(priceFor('OpenAI', 'gpt-99')).toBeNull();
    expect(priceFor('OpenRouter', 'some/unknown-model')).toBeNull();
    expect(priceFor(undefined, 'claude-opus-5-5')).toBeNull();
    expect(callCost('OpenAI', 'gpt-99', { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });

  it('has a price for every Anthropic and OpenAI model Devr routes to', () => {
    for (const family of MODEL_FAMILIES.filter((item) => item.provider !== 'OpenRouter')) {
      for (const model of [...family.strong, ...family.fast]) {
        expect(priceFor(family.provider, model), model).not.toBeNull();
      }
    }

    expect(priceFor('OpenAI', 'gpt-5.4')).toEqual({ input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 2.5 });
  });

  it('prices the OpenRouter models Devr would pick while its live list is unreachable', () => {
    for (const family of MODEL_FAMILIES.filter((item) => item.provider === 'OpenRouter')) {
      for (const list of [family.strong, family.fast]) {
        const picked = list.find((model) =>
          PROVIDER_METADATA.OpenRouter.staticModels.some((known) => known.name === model),
        );

        expect(picked === undefined || priceFor('OpenRouter', picked) !== null, picked).toBe(true);
      }
    }

    expect(priceFor('OpenRouter', 'openai/gpt-5.4')).toEqual({
      input: 2.5,
      output: 15,
      cacheRead: 0.25,
      cacheWrite: 2.5,
    });
  });

  it('uses prices a provider published with its model list', () => {
    const price = priceFromPerToken({
      prompt: '0.000004',
      completion: '0.00002',
      input_cache_read: '0.0000002',
      input_cache_write: '0.000005',
    });

    expect(price).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });

    registerModelPrices('OpenRouter', { 'anthropic/claude-opus-5.5': price! });
    expect(priceFor('OpenRouter', 'anthropic/claude-opus-5.5')).toEqual(price);
  });

  it('charges cache tokens at the input price when the list gives no cache price, and rejects bad prices', () => {
    expect(priceFromPerToken({ prompt: '0.000001', completion: '0.000002' })).toEqual({
      input: 1,
      output: 2,
      cacheRead: 1,
      cacheWrite: 1,
    });
    expect(priceFromPerToken({ prompt: '-1', completion: '-1' })).toBeNull();
    expect(priceFromPerToken({ prompt: undefined, completion: '0.1' })).toBeNull();
  });
});

describe('cost math', () => {
  const opus = ANTHROPIC_PRICES['claude-opus-5-5'];

  it('prices fresh input and output', () => {
    expect(costUsd(opus, { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 })).toBe(6);
  });

  it('prices cache reads and writes apart from fresh input (input is the total)', () => {
    // 100k total input: 80k read from cache, 15k written, 5k fresh; 2k output.
    const usd = costUsd(opus, { input: 100_000, output: 2_000, cacheRead: 80_000, cacheWrite: 15_000 });
    const expected = (5_000 * 4 + 80_000 * 0.2 + 15_000 * 5 + 2_000 * 20) / 1_000_000;

    expect(usd).toBeCloseTo(expected, 6);
    expect(usd).toBeCloseTo(0.151, 6);
  });

  it('a cached build is much cheaper than the same build uncached', () => {
    const cached = costUsd(opus, { input: 200_000, output: 0, cacheRead: 190_000, cacheWrite: 0 });
    const uncached = costUsd(opus, { input: 200_000, output: 0, cacheRead: 0, cacheWrite: 0 });

    expect(cached).toBeCloseTo(0.078, 6);
    expect(uncached).toBeCloseTo(0.8, 6);
  });

  it('never goes negative when cache counts exceed the reported input', () => {
    expect(costUsd(opus, { input: 10, output: 0, cacheRead: 100, cacheWrite: 0 })).toBeCloseTo(0.00002, 8);
    expect(costUsd(opus, { input: Number.NaN, output: -5, cacheRead: 0, cacheWrite: 0 })).toBe(0);
  });

  it('formats amounts and cache reuse', () => {
    expect(formatUsd(0.84)).toBe('$0.84');
    expect(formatUsd(0.004)).toBe('<$0.01');
    expect(formatUsd(0)).toBe('$0.00');
    expect(cacheReusePercent(1000, 620)).toBe(62);
    expect(cacheReusePercent(0, 0)).toBe(0);
  });
});

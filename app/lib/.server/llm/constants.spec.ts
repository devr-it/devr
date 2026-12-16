import { it, describe, expect } from 'vitest';
import * as limits from './constants';
import { PROVIDER_LIST as knownProviders } from '~/lib/models/catalog';

const reasoningIds = ['o1', 'o1-mini', 'o1-preview', 'o3', 'o3-mini', 'gpt-5', 'gpt-5-mini', 'GPT-5', 'O3-MINI'];
const plainIds = ['claude-3-5-sonnet-latest', 'gpt-4o', 'gpt-4', 'gemini-2.0-flash', ''];

describe('completion limits and model classification', () => {
  it('caps OpenRouter completions at 8192 tokens by default', () => {
    expect(limits.PROVIDER_COMPLETION_LIMITS.OpenRouter).toBe(8_192);
  });

  it('has a positive completion cap for each provider in the catalog', () => {
    const missing = knownProviders.map((p) => p.name).filter((name) => !(limits.PROVIDER_COMPLETION_LIMITS[name] > 0));
    expect(missing).toEqual([]);
  });

  it('offers a positive overall token ceiling', () => {
    expect(limits.MAX_TOKENS > 0).toBe(true);
  });

  it('permits exactly two response segments', () => {
    expect(limits.MAX_RESPONSE_SEGMENTS).toBe(2);
  });

  describe('reasoning model detection', () => {
    it.each(reasoningIds.map((id) => [id]))('treats "%s" as a reasoning model', (id) => {
      expect(limits.isReasoningModel(id)).toBe(true);
    });

    it.each(plainIds.map((id) => [id]))('treats "%s" as an ordinary model', (id) => {
      expect(limits.isReasoningModel(id)).toBe(false);
    });

    it('ignores ids carrying a vendor prefix, since only the start of the id is checked', () => {
      // Namespaced router ids are not flagged; flipping this would send sampling params to reasoning models.
      for (const namespaced of ['openai/o3', 'openai/gpt-5', 'vendor/some-o1-variant']) {
        expect(limits.isReasoningModel(namespaced)).toBe(false);
      }
    });
  });
});

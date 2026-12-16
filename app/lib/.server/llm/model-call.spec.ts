import { describe, expect, it } from 'vitest';
import { PROVIDER_COMPLETION_LIMITS } from './constants';
import { FALLBACK_COMPLETION_TOKENS, completionTokenLimit, modelCallSettings } from './model-call';

describe('completionTokenLimit', () => {
  it("prefers the model's own limit", () => {
    expect(completionTokenLimit({ provider: 'Anthropic', maxCompletionTokens: 12_000 })).toBe(12_000);
  });

  it("falls back to the service's default, then a safe fallback", () => {
    expect(completionTokenLimit({ provider: 'Anthropic', maxCompletionTokens: 0 })).toBe(
      PROVIDER_COMPLETION_LIMITS.Anthropic,
    );
    expect(completionTokenLimit({ provider: 'SomethingNew' })).toBe(FALLBACK_COMPLETION_TOKENS);
  });
});

describe('modelCallSettings', () => {
  const options = { temperature: 0.2, topP: 0.9, logitBias: {}, maxRetries: 0, tools: {} };

  it('keeps every option for an ordinary model', () => {
    expect(modelCallSettings('claude-opus-5-5', options)).toEqual({ reasoning: false, options });
  });

  it('drops sampling options and sets temperature 1 for a reasoning model', () => {
    expect(modelCallSettings('gpt-5.5', options)).toEqual({
      reasoning: true,
      options: { maxRetries: 0, tools: {} },
      temperature: 1,
    });
    expect(modelCallSettings('o3-mini', {}).reasoning).toBe(true);
  });
});

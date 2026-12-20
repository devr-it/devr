import { describe, expect, it } from 'vitest';
import { contextSize, isFreeModel, rankBy } from './model-search';

const models = [
  { name: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { name: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { name: 'gpt-5', label: 'GPT-5' },
];
const rank = (query: string) =>
  rankBy(
    models,
    query,
    (item) => [item.label, item.name],
    (item) => item.label,
  ).map((item) => item.name);

describe('model search', () => {
  it('lists alphabetically without a query', () => {
    expect(rank('')).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-5']);
  });

  it('needs every word, in any order', () => {
    expect(rank('opus claude')).toEqual(['claude-opus-5-5']);
    expect(rank('claude')).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(rank('gemini')).toEqual([]);
  });

  it('formats context sizes', () => {
    expect(contextSize(1_000_000)).toBe('1.0M');
    expect(contextSize(200_000)).toBe('200K');
    expect(contextSize(512)).toBe('512');
  });

  it('trusts OpenRouter on free models, else the name', () => {
    expect(isFreeModel({ name: 'x', label: 'X', provider: 'OpenRouter', isFree: false } as never)).toBe(false);
    expect(isFreeModel({ name: 'x:free', label: 'X', provider: 'Other' } as never)).toBe(true);
  });
});

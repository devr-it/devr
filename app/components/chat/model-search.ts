import type { ModelInfo } from '~/lib/models/types';

/*
 * Search for the model picker. A query matches when every word appears in the
 * name, label or context size; earlier and whole-word hits rank higher, and
 * with no query the list is alphabetical.
 */

export function contextSize(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }

  return tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(tokens);
}

function score(query: string, fields: string[]): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = fields.join(' ').toLowerCase();

  if (!words.every((word) => haystack.includes(word))) {
    return -1;
  }

  return words.reduce((total, word) => {
    const at = haystack.indexOf(word);
    const wholeWord = at === 0 || /[\s/:._-]/.test(haystack[at - 1]);

    return total + (wholeWord ? 10 : 5) - Math.min(at, 50) / 10;
  }, 0);
}

/** Items that match the query, best first (alphabetical when there is no query). */
export function rankBy<T>(items: T[], query: string, fields: (item: T) => string[], label: (item: T) => string): T[] {
  if (!query.trim()) {
    return [...items].sort((a, b) => label(a).localeCompare(label(b)));
  }

  return items
    .map((item) => ({ item, score: score(query, fields(item)) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || label(a.item).localeCompare(label(b.item)))
    .map((entry) => entry.item);
}

/** Free models: OpenRouter says so itself; elsewhere "free" in the name is the only hint. */
export function isFreeModel(model: ModelInfo): boolean {
  if (model.provider === 'OpenRouter' && model.isFree !== undefined) {
    return model.isFree;
  }

  return /free/i.test(model.name) || /free/i.test(model.label);
}

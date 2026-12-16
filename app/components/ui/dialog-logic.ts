/*
 * The confirmation dialog's typed-phrase rule, kept outside React so it can be
 * tested directly.
 */

/** Whether the confirm button may be pressed: no phrase required, or the phrase typed exactly (outer spaces ignored). */
export function phraseMatches(typed: string, phrase: string | undefined): boolean {
  return !phrase || typed.trim() === phrase;
}

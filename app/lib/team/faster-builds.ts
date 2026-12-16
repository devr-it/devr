/*
 * "Faster builds": an opt-in in Settings → Models. When on, the build model
 * runs in fast mode where it offers one (Claude Opus 5.5 on Anthropic direct),
 * writing about 2.5x faster at twice the price. Off by default; kept in a
 * cookie so it applies to this browser's requests.
 */
export const FASTER_BUILDS_COOKIE = 'fasterBuilds';

/** The model fast mode applies to, for the price shown next to the switch. */
export const FAST_MODE_MODEL = 'claude-opus-5-5';

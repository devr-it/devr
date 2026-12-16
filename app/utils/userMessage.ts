/*
 * What a person reads when something failed. Errors reach the UI from three places: the browser
 * ("Failed to fetch"), code ("Unexpected token '<'", "x is not a function") and our own routes,
 * which answer in plain words. Only the last kind is shown as it is.
 */

const NETWORK =
  /failed to fetch|networkerror|load failed|fetch failed|network request failed|network connection was lost|internet connection appears/i;

/** Wording of code, databases, servers and stack traces, never meant for people. */
const INTERNAL = [
  /\n\s*at .+:\d+/,
  /<!doctype|<html/i,
  /\b(ECONN[A-Z]+|ENOTFOUND|ENOENT|ETIMEDOUT|EACCES|EPIPE|EAI_AGAIN|[A-Z]\w*Error|PostgresError|SQLSTATE)\b/,
  /unexpected (token|end of|non-whitespace)|is not valid json|json\.parse/i,
  /is not (a function|defined|iterable|a constructor)|cannot (read|set) propert|undefined|\[object /i,
  /\b(relation|column|constraint) "|violates|syntax error at/i,
  /(^|[\s("'])(\/(app|usr|var|home|Users|tmp|root)\/|[A-Z]:\\)|node_modules|postgres(ql)?:\/\//,
];

const LONGEST = 400;

/** True when the text is plain words for a person, safe to show. */
export function isReadable(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    text.trim().length > 0 &&
    text.length <= LONGEST &&
    !NETWORK.test(text) &&
    !INTERNAL.some((pattern) => pattern.test(text))
  );
}

/**
 * The sentence to show for a failure: the server's or our own words when they are readable, else
 * what most likely happened. `fallback` says what did not work ("Could not save. Try again.").
 * `service` is who was asked, when that is not Devr itself (GitHub is called from the browser).
 */
export function userMessage(error: unknown, fallback = 'Something went wrong. Try again.', service = 'Devr'): string {
  const text = error instanceof Error ? error.message : null;

  if (text !== null && NETWORK.test(text)) {
    return `Can’t reach ${service}. Check your connection.`;
  }

  // A page instead of data: a proxy's or the server's own error page.
  if (error instanceof SyntaxError) {
    return `${service} had a problem. Try again.`;
  }

  return isReadable(text) ? text : fallback;
}

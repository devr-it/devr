/*
 * Secret redaction for logs and error messages. Anything that might carry a
 * key (a provider's error text, a URL, a header dump) goes through
 * redactSecrets before it is logged or shown, so a key that slips into a
 * message never reaches log storage or a browser.
 *
 * Plain, erasable TypeScript with no imports: the Studio (workerd), the
 * browser logger and the worker (Node type stripping) all load this file.
 * apphost/redact.mjs is the app host's copy; keep the two in step.
 */

export const REDACTED = '[REDACTED]';

/** [pattern, replacement]; a replacement keeps the harmless prefix so logs still say what kind of key it was. */
const RULES: [RegExp, string][] = [
  // Provider keys with a recognisable shape.
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, `sk-ant-${REDACTED}`],
  [/\bsk-(?:proj-|svcacct-|admin-|or-v1-)?[A-Za-z0-9_-]{16,}/g, `sk-${REDACTED}`],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}/g, `$1_$2_${REDACTED}`],
  [/\bgithub_pat_[A-Za-z0-9_]{16,}/g, `github_pat_${REDACTED}`],
  [/\b(gh[pousr])_[A-Za-z0-9]{16,}/g, `$1_${REDACTED}`],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, `glpat-${REDACTED}`],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, `xox-${REDACTED}`],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, `AIza${REDACTED}`],
  [/\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9_]{8,}/g, `re_${REDACTED}`],
  [/\bhooks\.slack\.com\/services\/[A-Za-z0-9/]+/g, `hooks.slack.com/services/${REDACTED}`],

  // Authorization headers and their values, whatever the token looks like.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],

  // Railway tokens are plain UUIDs, so only where they are named.
  [
    /\b(project-access-token|railway[_-]?(?:api[_-]?)?token)(["']?\s*[:=]\s*["']?)[A-Za-z0-9-]{8,}/gi,
    `$1$2${REDACTED}`,
  ],

  // Passwords in connection strings: postgres://user:password@host.
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${REDACTED}@`],

  // key=value / "key": "value" pairs whose name says secret.
  [
    /\b([A-Za-z0-9_-]*(?:api[_-]?key|secret|token|password|passwd|authorization|x-api-key)["']?\s*[:=]\s*["']?)(?!\[REDACTED\]|Bearer\b|Basic\b)[^\s"',;}&]{6,}/gi,
    `$1${REDACTED}`,
  ],
];

export function redactSecrets(text: string): string {
  let result = text;

  for (const [pattern, replacement] of RULES) {
    result = result.replace(pattern, replacement);
  }

  return result;
}

/** A loggable, redacted string for any thrown value (message and stack). */
export function redactError(error: unknown): string {
  if (error instanceof Error) {
    return redactSecrets(
      error.stack && error.stack.includes(error.message) ? error.stack : `${error.name}: ${error.message}`,
    );
  }

  return redactSecrets(typeof error === 'string' ? error : safeStringify(error));
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Redacts strings inside a value meant for a log line; Errors become redacted strings. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value);
  }

  if (value instanceof Error) {
    return redactError(value);
  }

  if (!value || typeof value !== 'object' || depth > 4) {
    return value;
  }

  // Only plain data is rebuilt; class instances (Request, Response, ...) are logged as they are.
  const proto = Object.getPrototypeOf(value);

  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }

  const out: Record<string, unknown> = {};

  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] =
      /api[_-]?key|secret|token|password|authorization|cookie/i.test(key) && typeof item === 'string'
        ? REDACTED
        : redactValue(item, depth + 1);
  }

  return out;
}

const INSTALLED = Symbol.for('devr.console-redaction');

/** Makes console.log/info/warn/error/debug redact every argument. Safe to call more than once. */
export function installConsoleRedaction(target: Console = console): void {
  const marked = target as Console & { [INSTALLED]?: boolean };

  if (marked[INSTALLED]) {
    return;
  }

  marked[INSTALLED] = true;

  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => original(...args.map((arg) => redactValue(arg)));
  }
}

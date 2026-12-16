/** Parses JSON, falling back when the text is missing or not valid JSON. */
export function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) {
    return fallback;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Reads a Cookie header into name → value; a value may itself contain "=". */
export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};

  for (const pair of (cookieHeader ?? '').split(';')) {
    const split = pair.indexOf('=');

    if (split <= 0) {
      continue;
    }

    const name = pair.slice(0, split).trim();

    if (name) {
      cookies[decode(name)] = decode(pair.slice(split + 1).trim());
    }
  }

  return cookies;
}

/** A cookie holding a JSON object; anything else (null, a list, a number, bad JSON) reads as empty. */
function objectCookie(cookieHeader: string | null, name: string): Record<string, unknown> {
  const parsed = safeJsonParse<unknown>(parseCookies(cookieHeader)[name], {});

  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

/** The person's own AI keys by provider; only string values count. */
export function getApiKeysFromCookie(cookieHeader: string | null): Record<string, string> {
  const keys: Record<string, string> = {};

  for (const [provider, key] of Object.entries(objectCookie(cookieHeader, 'apiKeys'))) {
    if (typeof key === 'string') {
      keys[provider] = key;
    }
  }

  return keys;
}

/** Per-provider settings saved in the browser. */
export function getProviderSettingsFromCookie(cookieHeader: string | null): Record<string, any> {
  return objectCookie(cookieHeader, 'providers');
}

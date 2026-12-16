/*
 * "Test key" on the setup pages: one tiny, free request to the service (list
 * models, or who-am-I), made from the server so the key never has to reach the
 * browser. Results are written for people, not developers.
 */

export interface KeyTestResult {
  ok: boolean;
  message: string;
}

type Fetch = typeof fetch;

const TIMEOUT_MS = 10_000;

interface Probe {
  service: string;
  request: (key: string) => { url: string; init: RequestInit };

  /** Some services answer 401/403 for keys that work but are limited on purpose. */
  limitedButValid?: (status: number, body: string) => boolean;
}

const PROBES: Record<string, Probe> = {
  ANTHROPIC_API_KEY: {
    service: 'Anthropic',
    request: (key) => ({
      url: 'https://api.anthropic.com/v1/models?limit=1',
      init: { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } },
    }),
  },
  OPENAI_API_KEY: {
    service: 'OpenAI',
    request: (key) => ({
      url: 'https://api.openai.com/v1/models',
      init: { headers: { Authorization: `Bearer ${key}` } },
    }),
  },
  GOOGLE_GENERATIVE_AI_API_KEY: {
    service: 'Google',
    request: (key) => ({
      url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      init: { headers: { 'x-goog-api-key': key } },
    }),
  },
  OPEN_ROUTER_API_KEY: {
    service: 'OpenRouter',
    request: (key) => ({
      url: 'https://openrouter.ai/api/v1/key',
      init: { headers: { Authorization: `Bearer ${key}` } },
    }),
  },
  GITHUB_TOKEN: {
    service: 'GitHub',
    request: (key) => ({
      url: 'https://api.github.com/user',
      init: {
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Devr',
        },
      },
    }),
  },
  RESEND_API_KEY: {
    service: 'Resend',
    request: (key) => ({
      url: 'https://api.resend.com/domains',
      init: { headers: { Authorization: `Bearer ${key}` } },
    }),

    // A "sending access" key can send email but not list domains, which is fine.
    limitedButValid: (status, body) => status === 401 && body.includes('restricted_api_key'),
  },
};

export function isTestableKey(name: string): boolean {
  return name in PROBES;
}

export async function testKey(name: string, key: string, fetchImpl: Fetch = fetch): Promise<KeyTestResult> {
  const probe = PROBES[name];

  if (!probe) {
    return { ok: false, message: 'This key can’t be tested. Save it and try the feature that uses it.' };
  }

  if (!key) {
    return { ok: false, message: 'There’s no key to test yet. Paste one first.' };
  }

  const { url, init } = probe.request(key);

  let response: Response;

  try {
    response = await fetchImpl(url, { ...init, method: 'GET', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return {
      ok: false,
      message: `Couldn’t reach ${probe.service}. Check that this server can connect to the internet, then try again.`,
    };
  }

  if (response.ok) {
    return { ok: true, message: `It works. ${probe.service} accepted this key.` };
  }

  const body = await response.text().catch(() => '');

  if (probe.limitedButValid?.(response.status, body)) {
    return { ok: true, message: `It works. ${probe.service} accepted this key (it can send, not manage).` };
  }

  switch (response.status) {
    case 401:
      return {
        ok: false,
        message: `${probe.service} didn’t accept this key. Copy it again, or create a new one.`,
      };
    case 400:
    case 403:
      return {
        ok: false,
        message: `${probe.service} recognised the key but refused it. Check that it is active and has access.`,
      };
    case 402:
      return {
        ok: false,
        message: `${probe.service} accepted the key, but the account has no funds or payment method set up.`,
      };
    case 429:
      return {
        ok: true,
        message: `${probe.service} accepted the key but is busy right now. It should work in a moment.`,
      };
    default:
      return {
        ok: false,
        message: `${probe.service} had a problem (error ${response.status}). Try again in a minute.`,
      };
  }
}

/*
 * A small fixed-window limiter for the test endpoint. In memory per server
 * instance, which is enough to stop a script from using this server to
 * hammer someone else's API.
 */
export function createRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }) {
  const hits = new Map<string, { start: number; count: number }>();

  return {
    /** True when the call is allowed (and counts it). */
    take(key: string, now = Date.now()): boolean {
      const entry = hits.get(key);

      if (!entry || now - entry.start >= windowMs) {
        hits.set(key, { start: now, count: 1 });

        if (hits.size > 5000) {
          for (const [other, value] of hits) {
            if (now - value.start >= windowMs) {
              hits.delete(other);
            }
          }
        }

        return true;
      }

      if (entry.count >= limit) {
        return false;
      }

      entry.count += 1;

      return true;
    },
  };
}

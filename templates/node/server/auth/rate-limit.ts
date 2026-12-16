/*
 * Sign-in throttling, in memory (one server instance). 5 wrong passwords for
 * one email from one address block that pair for 15 minutes; one address
 * failing 30 times is blocked too. A successful sign-in clears the pair.
 */

const WINDOW_MS = 15 * 60_000;
const PER_PAIR = 5;
const PER_ADDRESS = 30;

const failures = new Map<string, { count: number; resetAt: number }>();

function count(key: string, now: number) {
  const entry = failures.get(key);
  return entry && entry.resetAt > now ? entry.count : 0;
}

function bump(key: string, now: number) {
  const entry = failures.get(key);

  if (!entry || entry.resetAt <= now) {
    failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export const loginLimiter = {
  /** Seconds to wait, or 0 when a sign-in attempt may go ahead. */
  retryAfter(email: string, address: string, now = Date.now()): number {
    const keys = [
      [`pair:${address}:${email}`, PER_PAIR],
      [`address:${address}`, PER_ADDRESS],
    ] as const;

    for (const [key, limit] of keys) {
      if (count(key, now) >= limit) {
        return Math.ceil((failures.get(key)!.resetAt - now) / 1000);
      }
    }

    return 0;
  },
  fail(email: string, address: string, now = Date.now()) {
    bump(`pair:${address}:${email}`, now);
    bump(`address:${address}`, now);
  },
  succeed(email: string, address: string) {
    failures.delete(`pair:${address}:${email}`);
  },
  reset() {
    failures.clear();
  },
};

setInterval(() => {
  const now = Date.now();

  for (const [key, entry] of failures) {
    if (entry.resetAt <= now) {
      failures.delete(key);
    }
  }
}, 60_000).unref();

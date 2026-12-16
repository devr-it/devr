/*
 * The API keys a person typed into Devr, as kept in the `apiKeys` cookie, and
 * how a service's key status reads in the model settings. Pure.
 */

const parsed = new Map<string, Record<string, string>>();

/** The stored keys by service name; a damaged or foreign cookie reads as no keys. */
export function parseStoredKeys(raw: string | undefined): Record<string, string> {
  if (!raw) {
    return {};
  }

  const cached = parsed.get(raw);

  if (cached) {
    return cached;
  }

  let keys: Record<string, string> = {};

  try {
    const value: unknown = JSON.parse(raw);

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys = Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
    }
  } catch {
    keys = {};
  }

  parsed.set(raw, keys);

  return keys;
}

export type KeyStatus = { set: true; label: string } | { set: false; label: string };

export function keyStatus(typedKey: string, serverHasKey: boolean): KeyStatus {
  if (typedKey) {
    return { set: true, label: 'Set via UI' };
  }

  if (serverHasKey) {
    return { set: true, label: 'Set via environment variable' };
  }

  return { set: false, label: 'Not Set (Please set via UI or ENV_VAR)' };
}

/*
 * Whether the server already has a key for each service, asked once per
 * service per page load; concurrent askers share one request.
 */
export function createServerKeyCheck(ask: (provider: string) => Promise<boolean>) {
  const answers = new Map<string, Promise<boolean>>();

  return (provider: string): Promise<boolean> => {
    let answer = answers.get(provider);

    if (!answer) {
      answer = ask(provider).catch((error: unknown) => {
        // A failed check is asked again next time instead of being remembered as "no key".
        answers.delete(provider);
        throw error;
      });
      answers.set(provider, answer);
    }

    return answer;
  };
}

/*
 * One request from a person becomes many model calls (every project tool
 * result sends the conversation back). The project context and the date sit
 * before the conversation in the prompt, so if they change between those
 * calls, the whole conversation is re-written to the cache each time instead
 * of read from it. Freezing them for the length of one turn keeps the prefix
 * byte-identical; the model still sees fresh file contents in tool results.
 */
import { currentOrgId } from '~/lib/.server/team/tenant';

const MAX_TURNS = 400;
const frozen = new Map<string, { context: string; volatile?: string }>();

export function freezeTurnContext(
  turnKey: string | undefined,
  current: { context: string; volatile?: string },
): { context: string; volatile?: string } {
  if (!turnKey) {
    return current;
  }

  // Never shared between organizations, whatever the ids look like.
  turnKey = `${currentOrgId() ?? ''}|${turnKey}`;

  const existing = frozen.get(turnKey);

  if (existing) {
    // Refresh recency.
    frozen.delete(turnKey);
    frozen.set(turnKey, existing);

    return existing;
  }

  frozen.set(turnKey, current);

  while (frozen.size > MAX_TURNS) {
    const oldest = frozen.keys().next().value;

    if (oldest === undefined) {
      break;
    }

    frozen.delete(oldest);
  }

  return current;
}

/** The turn a request belongs to: the newest message the person sent. */
export function turnKeyFor(scope: string, messages: ReadonlyArray<{ id?: string; role?: string }>) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];

    if (message.role === 'user') {
      return message.id ? `${scope}:${message.id}:${index}` : undefined;
    }
  }

  return undefined;
}

export function resetTurnContextForTests() {
  frozen.clear();
}

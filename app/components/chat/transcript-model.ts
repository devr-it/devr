/*
 * Small rules behind the chat transcript: row keys, which checkpoints kept
 * the app's data, and the address that rewinds to a message. Pure.
 */

import type { DataCheckpointSummary } from './CheckpointRow';

/** Stable keys from message ids, so rows keep their state when older messages are put back in front. */
export function rowKeys(ids: Array<string | undefined>): string[] {
  const used = new Set<string>();

  return ids.map((id, index) => {
    const base = id || `row-${index}`;

    let key = base;

    for (let repeat = 1; used.has(key); repeat++) {
      key = `${base}#${repeat}`;
    }

    used.add(key);

    return key;
  });
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The /api/checkpoints answer as message id → kept data; anything malformed is skipped. */
export function dataCheckpointsFrom(body: unknown): Map<string, DataCheckpointSummary> {
  const rows = (body as { checkpoints?: unknown } | null)?.checkpoints;
  const result = new Map<string, DataCheckpointSummary>();

  if (!Array.isArray(rows)) {
    return result;
  }

  for (const row of rows) {
    const { messageId, users, records } = (row ?? {}) as Record<string, unknown>;

    if (typeof messageId === 'string' && isCount(users) && isCount(records)) {
      result.set(messageId, { users, records });
    }
  }

  return result;
}

/** The query string that reloads the chat rewound to a message, keeping the other parameters. */
export function rewindSearch(search: string, messageId: string): string {
  const params = new URLSearchParams(search);
  params.set('rewindTo', messageId);

  return params.toString();
}

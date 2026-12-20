/** Both storage engines order restores by transcript position, independent of key order. */
export function latestCheckpoint(messages: readonly { id: string }[], available: Iterable<string>) {
  const keys = new Set(available);
  return messages.findLast((turn) => keys.has(turn.id))?.id;
}

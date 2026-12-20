/**
 * Collects calls made within `windowMs` and hands them to `flush` as one batch.
 * Batches never overlap: a new batch waits until the previous flush settles, so
 * file-watch events reach the store in the order they happened.
 */
export function bufferWatchEvents<Args extends unknown[]>(windowMs: number, flush: (batch: Args[]) => unknown) {
  let pending: Args[] = [];
  let timer: number | undefined;
  let lastFlush: Promise<unknown> = Promise.resolve();

  const drain = async () => {
    await lastFlush;

    const batch = pending;
    pending = [];
    timer = undefined;

    if (batch.length) {
      lastFlush = Promise.resolve(flush(batch));
    }
  };

  return (...call: Args) => {
    pending.push(call);
    timer ??= self.setTimeout(drain, windowMs);
  };
}

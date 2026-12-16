/** Minimum gap between two saves made while a reply is still streaming in. */
const STREAMING_SAVE_GAP_MS = 750;

type SaveJob = () => Promise<void>;

/** A streaming save that has not started yet; newer samples overwrite it in place. */
interface WaitingSave {
  job: SaveJob;
  done: () => void;
  fail: (error: unknown) => void;
  wakeUp?: ReturnType<typeof setTimeout>;
}

/**
 * Runs chat saves one after another. While a reply streams, only the newest
 * sample is kept: a waiting save is replaced instead of piling up, and streaming
 * saves are spaced at least STREAMING_SAVE_GAP_MS apart. Final saves skip the wait.
 */
export function createChatSaveQueue() {
  let tail: Promise<void> = Promise.resolve();
  let waiting: WaitingSave | null = null;
  let lastStreamingSave = Number.NEGATIVE_INFINITY;

  const runInOrder = (job: SaveJob): Promise<void> => {
    const run = tail.then(job);

    // A failed save must not stop the ones after it.
    tail = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  };

  const discardCheckpoint = () => {
    const dropped = waiting;
    waiting = null;
    lastStreamingSave = Number.NEGATIVE_INFINITY;

    if (dropped) {
      clearTimeout(dropped.wakeUp);
      dropped.done();
    }
  };

  const startWaiting = (entry: WaitingSave) => {
    void runInOrder(async () => {
      if (waiting !== entry) {
        return; // dropped or already superseded by a final save
      }

      waiting = null;
      lastStreamingSave = performance.now();

      try {
        await entry.job();
        entry.done();
      } catch (error) {
        entry.fail(error);
      }
    });
  };

  const submit = (save: SaveJob, isStreaming: boolean): Promise<void> => {
    if (!isStreaming) {
      discardCheckpoint();
      return runInOrder(save);
    }

    return new Promise<void>((resolve, reject) => {
      if (waiting) {
        // Settle the older caller and let this sample take its slot.
        waiting.done();
        waiting.job = save;
        waiting.done = resolve;
        waiting.fail = reject;

        return;
      }

      const entry: WaitingSave = { job: save, done: resolve, fail: reject };
      waiting = entry;

      const wait = lastStreamingSave + STREAMING_SAVE_GAP_MS - performance.now();

      if (wait <= 0) {
        startWaiting(entry);
      } else {
        entry.wakeUp = setTimeout(() => startWaiting(entry), Math.ceil(wait));
      }
    });
  };

  return { submit, discardCheckpoint };
}

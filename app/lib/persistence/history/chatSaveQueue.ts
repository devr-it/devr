import { SerialExecutor } from '~/lib/common/serial-executor';

type Write = () => Promise<void>;
type Sample = { write: Write; resolve: () => void; reject: (error: unknown) => void };

/**
 * One replaceable checkpoint can wait behind active writes. A final save
 * cancels that slot without cancelling a write that has already started.
 */
export function createChatSaveQueue() {
  const executor = new SerialExecutor();

  let deadline = 0;
  let current: Sample | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancelSample() {
    clearTimeout(timer);
    current?.resolve();
    current = undefined;
  }

  function discardCheckpoint() {
    cancelSample();
    deadline = 0;
  }

  function schedule(sample: Sample) {
    void executor
      .submit(async () => {
        if (current !== sample) {
          return;
        }

        current = undefined;
        deadline = performance.now() + 750;
        await sample.write();
      })
      .then(sample.resolve, sample.reject);
  }

  function submit(write: Write, streaming: boolean) {
    if (!streaming) {
      discardCheckpoint();
      return executor.submit(write);
    }

    cancelSample();

    return new Promise<void>((resolve, reject) => {
      const sample = { write, resolve, reject };
      current = sample;

      const delay = Math.ceil(deadline - performance.now());

      if (delay > 0) {
        timer = setTimeout(() => schedule(sample), delay);
      } else {
        schedule(sample);
      }
    });
  }

  return { discardCheckpoint, submit };
}

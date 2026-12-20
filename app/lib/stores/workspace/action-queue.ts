/*
 * Ordering for everything that changes the project from the chat.
 *
 * Model actions, project mutations from tools and project resets all go
 * through one chain, so they never interleave. Streamed samples of the same
 * action are coalesced: only the last sample inside the quiet period runs.
 *
 * Each reset starts a new epoch. Work scheduled in an earlier epoch is
 * dropped instead of writing into the next project.
 */

import { SerialExecutor } from '~/lib/common/serial-executor';

type Task = () => Promise<unknown>;

interface Coalesced {
  epoch: number;
  timer: ReturnType<typeof setTimeout>;
  run: Task;
}

export class ActionQueue {
  readonly #jobs = new SerialExecutor();
  #fileTail: Promise<unknown> = Promise.resolve();
  #epoch = 0;
  #running = new Set<Promise<unknown>>();
  #coalesced = new Map<string, Coalesced>();
  #onError: (message: string, error: unknown) => void;
  #quietMs: number;

  constructor(onError: (message: string, error: unknown) => void, quietMs = 100) {
    this.#onError = onError;
    this.#quietMs = quietMs;
  }

  /** Increases on every `nextEpoch()`; captured by work to know whether it is still wanted. */
  get epoch() {
    return this.#epoch;
  }

  isCurrent(epoch: number) {
    return epoch === this.#epoch;
  }

  /** Drops every coalesced sample that has not run yet and starts a new epoch. */
  nextEpoch() {
    this.#epoch++;

    for (const pending of this.#coalesced.values()) {
      clearTimeout(pending.timer);
    }

    this.#coalesced.clear();
  }

  /**
   * Runs `task` after everything queued before it. A failure is reported and
   * the chain continues; the returned promise always resolves.
   */
  enqueue(task: Task, { touchesFiles = false } = {}): Promise<void> {
    const done = this.#jobs.submit(task).then(
      () => undefined,
      (error) => this.#onError('Queued action failed', error),
    );

    if (touchesFiles) {
      this.#fileTail = done;
    }

    return done;
  }

  /** Runs `task` in order like `enqueue`, but hands its result or error to the caller. */
  enqueueWithResult<T>(task: () => Promise<T>): Promise<T> {
    return this.#jobs.submit(task);
  }

  /**
   * Schedules `task` under `key` once no newer sample for the same key arrives
   * within the quiet period. It does not wait for the queue.
   */
  coalesce(key: string, task: Task) {
    const previous = this.#coalesced.get(key);

    if (previous) {
      clearTimeout(previous.timer);
    }

    const epoch = this.#epoch;

    const timer = setTimeout(() => {
      this.#coalesced.delete(key);
      this.#start({ epoch, timer, run: task });
    }, this.#quietMs);

    this.#coalesced.set(key, { epoch, timer, run: task });
  }

  /** Runs `task` now and keeps it in the set `drain()` waits for. */
  async track(task: Task): Promise<void> {
    const running = task();
    this.#running.add(running);

    try {
      await running;
    } finally {
      this.#running.delete(running);
    }
  }

  /** Resolves once file actions queued so far (and any queued after them while waiting) are done. */
  async drainFiles() {
    while (true) {
      const tail = this.#fileTail;
      await tail;

      if (tail === this.#fileTail) {
        return;
      }
    }
  }

  /** Resolves once the queue, the coalesced samples and the tracked work are all finished. */
  async drain() {
    while (true) {
      const tail = this.#jobs.pending;
      await tail;
      this.#flushCoalesced();

      if (this.#running.size > 0) {
        await Promise.allSettled([...this.#running]);
        continue;
      }

      if (this.#coalesced.size === 0 && tail === this.#jobs.pending) {
        return;
      }
    }
  }

  #flushCoalesced() {
    for (const [key, pending] of this.#coalesced) {
      clearTimeout(pending.timer);
      this.#coalesced.delete(key);
      this.#start(pending);
    }
  }

  #start(pending: Coalesced) {
    if (!this.isCurrent(pending.epoch)) {
      return;
    }

    this.track(pending.run).catch((error) => this.#onError('Streamed action failed', error));
  }
}

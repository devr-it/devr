/** A private FIFO per owner. A rejected job reaches its caller without poisoning the next job. */
export class SerialExecutor {
  #tail: Promise<void> = Promise.resolve();

  get pending() {
    return this.#tail;
  }

  submit<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(job);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }
}

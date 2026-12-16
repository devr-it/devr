/**
 * A map that holds at most `capacity` entries and, when full, forgets the
 * one read or written longest ago.
 */
export class LruCache<K, V> {
  readonly capacity: number;
  #entries = new Map<K, V>();

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`LruCache capacity must be a positive integer, got ${capacity}`);
    }

    this.capacity = capacity;
  }

  get size(): number {
    return this.#entries.size;
  }

  /** The value for `key`, which also becomes the most recently used entry. */
  get(key: K): V | undefined {
    if (!this.#entries.has(key)) {
      return undefined;
    }

    const value = this.#entries.get(key) as V;

    // A Map iterates in insertion order, so re-inserting moves the key to the "newest" end.
    this.#entries.delete(key);
    this.#entries.set(key, value);

    return value;
  }

  set(key: K, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);

    while (this.#entries.size > this.capacity) {
      const oldest = this.#entries.keys().next().value as K;
      this.#entries.delete(oldest);
    }
  }

  clear(): void {
    this.#entries.clear();
  }
}

/** Runs async work one at a time per key; different keys run independently. */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(fn);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}

/**
 * Makes commands safe to retry.
 * - Same key and same fingerprint: returns the original result; `start` is not called again.
 *   Simultaneous callers share one in-flight promise.
 * - Same key, different fingerprint: rejected with the error from `onConflict`.
 * - A failed command is forgotten, so it can be retried with the same key.
 */
export class IdempotencyRegistry<T> {
  private readonly seen = new Map<string, { fingerprint: string; result: Promise<T> }>();

  constructor(private readonly onConflict: (key: string) => Error) {}

  once(key: string, fingerprint: string, start: () => Promise<T>): Promise<T> {
    const prior = this.seen.get(key);
    if (prior) {
      return prior.fingerprint === fingerprint ? prior.result : Promise.reject(this.onConflict(key));
    }
    const result = start();
    this.seen.set(key, { fingerprint, result });
    result.catch(() => {
      if (this.seen.get(key)?.result === result) this.seen.delete(key);
    });
    return result;
  }
}

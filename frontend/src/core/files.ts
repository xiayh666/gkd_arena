import * as Effect from 'effect/Effect';
import {fromPromise, run} from './tasks';

/** Hold the browser lock until the callback and its finalizers have settled. */
export function withFileLock<A>(key: string, work: Effect.Effect<A, Error>) {
  return Effect.suspend(() => {
    const locks = globalThis.navigator?.locks;
    if (!locks) return work;
    return fromPromise(signal => locks.request(key, {signal}, () => run(work, signal)));
  });
}

/** Deduplicate concurrent readers. Results live only as long as the operation.
 * Effect.cached interrupts the source when its last waiting fiber leaves. */
export class SharedReads<K, A> {
  private readonly jobs = new Map<K, Effect.Effect<A, Error>>();

  read(key: K, source: Effect.Effect<A, Error>) {
    return Effect.suspend(() => {
      const current = this.jobs.get(key);
      if (current) return current;
      const clear = Effect.sync(() => {
        if (this.jobs.get(key) === shared) this.jobs.delete(key);
      });
      const shared: Effect.Effect<A, Error> = Effect.runSync(Effect.cached(Effect.ensuring(source, clear)));
      this.jobs.set(key, shared);
      return shared;
    });
  }
}

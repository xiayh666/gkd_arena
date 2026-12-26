import * as Effect from 'effect/Effect';
import {fromPromise, run} from './tasks';

/** Hold the browser lock until the callback and its finalizers have settled. */
export function withFileLock<A>(key: string, work: Effect.Effect<A, Error>) {
  return Effect.suspend(() => {
    const locks = globalThis.navigator?.locks;
    if (!locks) return work;
    // lib.dom declares Promise<T> even when T is a promise. Web Locks
    // actually awaits the callback and exposes its resolved value.
    return fromPromise<A>(async signal => await locks.request(key, {signal}, () => run(work, signal)));
  });
}

/** Concurrent readers share one operation. Keep successful results only for
 * immutable sources. The last departing reader interrupts a pending source. */
export class SharedReads<K, A> {
  private readonly jobs = new Map<K, Effect.Effect<A, Error>>();

  constructor(private readonly retain: 'pending' | 'success' = 'pending') {}

  clear() { this.jobs.clear(); }

  read(key: K, source: Effect.Effect<A, Error>) {
    return Effect.suspend(() => {
      const current = this.jobs.get(key);
      if (current) return current;
      const clear = Effect.sync(() => {
        if (this.jobs.get(key) === shared) this.jobs.delete(key);
      });
      const shared: Effect.Effect<A, Error> = Effect.runSync(Effect.cached(
        Effect.onExit(source, exit => exit._tag === 'Success' && this.retain === 'success' ? Effect.void : clear),
      ));
      this.jobs.set(key, shared);
      return shared;
    });
  }
}

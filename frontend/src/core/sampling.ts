import * as Effect from 'effect/Effect';
import {attempt, fromPromise, poll, withDeadline} from './tasks';

interface Sampling<A> {
  read: (signal: AbortSignal) => Promise<A>;
  interval: number;
  timeout: number;
  enabled?: () => boolean;
  accept: (value: A) => void;
  unavailable: (reason: Error) => void;
}

/** Pull one observation at a time. An interrupted read cannot publish into a
 * different selection. Each observer chooses what a missing sample means. */
export function sample<A>(source: Sampling<A>) {
  const read = withDeadline(fromPromise(source.read), source.timeout).pipe(
    Effect.flatMap(value => attempt(() => source.accept(value))),
    Effect.catch(reason => Effect.sync(() => source.unavailable(reason))),
  );
  return Effect.runCallback(poll(
    Effect.suspend(() => source.enabled && !source.enabled() ? Effect.void : read),
    source.interval,
  ));
}

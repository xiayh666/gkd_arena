import * as Effect from 'effect/Effect';
import type * as S from 'effect/Schema';
import {contract} from './contract';
import {attempt, fromPromise, poll, withDeadline} from './tasks';

interface Sampling<A> {
  read: Effect.Effect<A, Error>;
  interval: number;
  timeout: number;
  enabled?: () => boolean;
  accept: (value: A) => void;
  unavailable: (reason: Error) => void;
}

export function feedback<A>(schema: S.Schema<A>, message: string) {
  const validate = contract(schema, message);
  return (request: (signal: AbortSignal) => Promise<Response>) =>
    fromPromise<unknown>(async signal => {
      const reply = await request(signal);
      if (!reply.ok) throw Error(message);
      return reply.json();
    }).pipe(Effect.flatMap(validate));
}

/** Pull one observation at a time. Interruption stops the body and the
 * interval. Each observer chooses what to do with a failed or stale sample. */
export function observations<A>(source: Sampling<A>) {
  const read = withDeadline(source.read, source.timeout).pipe(
    Effect.flatMap(value => attempt(() => source.accept(value))),
    Effect.catch(reason => Effect.sync(() => source.unavailable(reason))),
  );
  return poll(Effect.suspend(() => source.enabled && !source.enabled() ? Effect.void : read), source.interval);
}

export function sample<A>(source: Sampling<A>) {
  return Effect.runCallback(observations(source));
}

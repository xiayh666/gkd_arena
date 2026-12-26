import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {asError} from './tasks';

export type Query<A> =
  | {status: 'pending'; data?: A; error?: undefined}
  | {status: 'success'; data: A; error?: undefined}
  | {status: 'failure'; data?: A; error: Error};

// One scope owns one query identity. Refresh retains the last confirmed value.
// A local acknowledgement supersedes reads even when the underlying SDK cannot
// interrupt them. A paused query can be resumed with a new request.
export function openQuery<A>() {
  return Effect.gen(function*() {
    const state = yield* SubscriptionRef.make<Query<A>>({status:'pending'});
    const reader = yield* FiberHandle.make<void, never>();
    let revision = 0;
    let active = false;
    const pause = Effect.suspend(() => {
      active = false;
      revision++;
      return FiberHandle.clear(reader);
    });
    yield* Effect.addFinalizer(() => pause);

    function reload<E, R>(load: () => Effect.Effect<A, E, R>) {
      return Effect.gen(function*() {
        active = true;
        const id = ++revision;
        const publish = (query: Query<A>) => SubscriptionRef.update(state, current => id === revision ? query : current);
        const {data} = yield* SubscriptionRef.get(state);
        yield* publish({status:'pending', data});
        if (id !== revision) return;
        // Register ownership before calling the loader. A synchronous loader
        // can itself request another refresh, which must win that race.
        const gate = yield* Deferred.make<void>();
        const request = Effect.matchCauseEffect(Effect.suspend(load), {
          onSuccess: value => publish({status:'success', data:value}),
          onFailure: cause => Cause.hasInterruptsOnly(cause) ? Effect.void
            : publish({status:'failure', data, error:asError(Cause.squash(cause))}),
        });
        yield* Effect.uninterruptible(Effect.andThen(
          FiberHandle.run(reader, Effect.andThen(Deferred.await(gate), request)),
          Deferred.succeed(gate, undefined),
        ));
      });
    }
    const update = (change: (previous: A) => A) => Effect.gen(function*() {
      const {data} = yield* SubscriptionRef.get(state);
      if (!active || data === undefined) return;
      const next = change(data);
      revision++;
      yield* SubscriptionRef.set(state, {status:'success', data:next});
      yield* FiberHandle.clear(reader);
    });
    return {reload, pause, update, snapshot:SubscriptionRef.get(state), changes:SubscriptionRef.changes(state)};
  });
}

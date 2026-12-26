import * as Effect from 'effect/Effect';
import * as PubSub from 'effect/PubSub';
import type * as Scope from 'effect/Scope';

export interface Changes<A> {
  readonly publish: (value: A) => Effect.Effect<void>;
  readonly listen: (receive: (value: A) => Effect.Effect<void>) => Effect.Effect<void, never, Scope.Scope>;
}

// The producer owns the channel. Each consumer owns its subscription and
// receives confirmed changes in order, without replaying earlier writes.
export function changes<A>(): Effect.Effect<Changes<A>, never, Scope.Scope> {
  return Effect.gen(function*() {
    const channel = yield* Effect.acquireRelease(PubSub.unbounded<A>(), PubSub.shutdown);
    return {
      publish: value => Effect.asVoid(PubSub.publish(channel, value)),
      listen: receive => Effect.gen(function*() {
        const subscription = yield* PubSub.subscribe(channel);
        yield* Effect.forkScoped(Effect.forever(Effect.flatMap(PubSub.take(subscription), receive)),
          {startImmediately:true});
      }),
    };
  });
}

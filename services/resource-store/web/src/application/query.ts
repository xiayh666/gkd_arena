import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { StoreError } from "../transport";

export interface Result<A> {
  readonly pending: boolean;
  readonly data?: A;
  readonly error?: StoreError;
}

export interface Query<A> {
  readonly changes: Stream.Stream<Result<A>>;
  readonly snapshot: Effect.Effect<Result<A>>;
  readonly refresh: Effect.Effect<void>;
}

interface Policy {
  readonly manual?: boolean;
  readonly delay?: number;
  readonly retain?: boolean;
  readonly next?: Effect.Effect<void>;
}

// Each selection owns one reader. A manual retry, a timer and a visible tab
// all wake that same reader. A successful acquisition (including a model)
// lives until the next read or the enclosing selection closes.
export function openQuery<A, R>(
  read: (previous?: A) => Effect.Effect<A, StoreError, R | Scope.Scope>, policy: Policy = {}
): Effect.Effect<Query<A>, never, R | Scope.Scope> {
  return Effect.gen(function*() {
    const state = yield* SubscriptionRef.make<Result<A>>({pending: !policy.manual});
    const requests = yield* Queue.sliding<void>(1);
    yield* Effect.addFinalizer(() => Queue.shutdown(requests));
    const manual = Queue.take(requests);
    const wake = policy.next ? Effect.raceFirst(manual, policy.next) : manual;
    const refresh = Effect.suspend(() => SubscriptionRef.getUnsafe(state).pending
      ? Effect.void : Effect.asVoid(Queue.offer(requests, undefined)));

    const cycle = Effect.gen(function*() {
      const last = yield* SubscriptionRef.get(state);
      if (!last.pending) yield* SubscriptionRef.set(state, policy.retain ? {...last, pending: true} : {pending: true});
      // A manual wake racing the timer is satisfied by this same read.
      yield* Queue.clear(requests);
      const attempt = Effect.scoped(Effect.gen(function*() {
        const data = yield* read(last.data);
        yield* SubscriptionRef.set(state, {data, pending: false});
        yield* wake;
      }));
      // Failed acquisitions have already released any partial resources.
      yield* Effect.catch(attempt, error => Effect.gen(function*() {
        yield* SubscriptionRef.set(state, {data: policy.retain ? last.data : undefined, pending: false, error});
        yield* wake;
      }));
    });
    yield* Effect.forkScoped(Effect.gen(function*() {
      if (policy.manual) yield* manual;
      if (policy.delay) yield* Effect.sleep(policy.delay);
      yield* Effect.forever(cycle);
    }));
    return {changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), refresh};
  });
}

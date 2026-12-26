import * as Effect from 'effect/Effect';
import * as Queue from 'effect/Queue';

// For absolute settings only. An in-flight change runs to completion. New
// values replace only the waiting value. A rejected write drops the backlog,
// leaving further action to the operator. Never use this for discrete commands.
export function latestWrites<A, E, R>(
  write: (input: A) => Effect.Effect<void, E, R>,
  rejected: (error: E, input: A) => void,
) {
  return Effect.gen(function*() {
    const queue = yield* Effect.acquireRelease(Queue.sliding<A>(1), Queue.shutdown);
    yield* Effect.forkScoped(Effect.forever(Effect.gen(function*() {
      const input = yield* Queue.take(queue);
      yield* write(input).pipe(Effect.catch(error => Effect.gen(function*() {
        yield* Queue.clear(queue);
        rejected(error, input);
      })));
    })));
    return (input: A) => { Queue.offerUnsafe(queue, input); };
  });
}

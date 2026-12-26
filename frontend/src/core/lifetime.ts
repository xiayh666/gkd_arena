import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';

// Register teardown before moving to the next step. A partial startup unwinds
// everything already acquired, in reverse order, on failure or interruption.
export function subscribe(open: () => () => void) {
  return Effect.asVoid(Effect.acquireRelease(Effect.sync(open), close => Effect.sync(close)));
}

export function listen(target: EventTarget, type: string, listener: EventListener) {
  return subscribe(() => {
    target.addEventListener(type, listener);
    return () => target.removeEventListener(type, listener);
  });
}

export function lifetime<A>(setup: Effect.Effect<A, never, Scope.Scope>): () => void {
  return Effect.runCallback(Effect.scoped(Effect.andThen(setup, Effect.never)));
}

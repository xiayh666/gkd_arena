import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import {useCallback, useLayoutEffect, useRef, useState} from 'react';

// A runtime belongs to one committed mount, never to render. StrictMode can
// release the scope and create it again without reusing a disposed runtime.
export function useService<R, A>(
  layer: Layer.Layer<R> | null,
  changes: Effect.Effect<Stream.Stream<A>, never, R>,
  initial: A,
) {
  const session = useRef<ManagedRuntime.ManagedRuntime<R, never>>();
  const [state, set] = useState<A>(initial);
  useLayoutEffect(() => {
    set(() => initial);
    if (!layer) return;
    const runtime = ManagedRuntime.make(layer);
    session.current = runtime;
    const unsubscribe = runtime.runCallback(Effect.flatMap(changes, stream =>
      Stream.runForEach(stream, value => Effect.sync(() => set(() => value))),
    ));
    return () => {
      session.current = undefined;
      unsubscribe();
      void runtime.dispose();
    };
  }, [layer, changes, initial]);

  const dispatch = useCallback((command: Effect.Effect<void, never, R>) => {
    session.current?.runFork(command);
  }, []);
  const execute = useCallback(<B, E>(command: Effect.Effect<B, E, R>) =>
    session.current?.runPromiseExit(command), []);
  return {state, dispatch, execute};
}

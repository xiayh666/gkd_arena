import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import {useLayoutEffect, useRef, type DependencyList} from 'react';
import {lifetime} from '../core/lifetime';

// Own an imperative port for one committed selection. The component can
// call it synchronously from an input event. The scope, including child
// fibers and event subscriptions, is closed on replacement or unmount.
export function useScoped<A>(open: () => Effect.Effect<A, never, Scope.Scope> | undefined, keys: DependencyList) {
  const handle = useRef<A>();
  useLayoutEffect(() => {
    const setup = open();
    if (!setup) return;
    const close = lifetime(Effect.tap(setup, value => Effect.sync(() => { handle.current = value; })));
    return () => {
      handle.current = undefined;
      close();
    };
  }, keys);
  return handle;
}

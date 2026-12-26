import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import {useLayoutEffect, useMemo, type DependencyList} from 'react';
import type {Services} from '../application/workspace';
import {useServices} from './Application';

// The parent application owns the entire port, including setup. The view
// may also release it earlier when its selected object changes.
export function useScoped<A>(
  open: () => Effect.Effect<A, never, Scope.Scope | Services> | undefined, keys: DependencyList,
) {
  const app = useServices();
  const handle = useMemo(() => ({current: undefined as A | undefined}), [app, ...keys]);
  useLayoutEffect(() => {
    const setup = open();
    if (!setup) return;
    let live = true;
    const close = app.observe(Effect.scoped(Effect.gen(function*() {
      const value = yield* setup;
      if (live) handle.current = value;
      yield* Effect.never;
    })), {success: () => {}, failure: error => app.dispatch(Effect.die(error))});
    return () => {
      live = false;
      handle.current = undefined;
      close();
    };
  }, [app, handle]);
  return handle;
}

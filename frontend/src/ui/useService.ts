import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {Services, Platform} from '../application/workspace';
import type {Application} from '../core/application';
import {useServices, usePlatform} from './Application';

// Observe an existing service without allocating another instance.
export function useSnapshot<R, A>(app: Application<R>, stream: Stream.Stream<A>, initial: A) {
  const owner = useMemo(() => Symbol(), [app, stream]);
  const [result, set] = useState<{owner: symbol; value: A}>();
  useLayoutEffect(() => app.observe(
    Stream.runForEach(stream, value => Effect.sync(() => set({owner, value}))),
    {success: () => {}, failure: error => app.dispatch(Effect.die(error))},
  ), [app, stream, owner]);
  return result?.owner === owner ? result.value : initial;
}

// One scope per committed selection. Retained callbacks cannot accidentally
// operate on the next selection, including when switching A → B → A.
function useMounted<P, R, A>(
  parent: Application<P>, layer: Layer.Layer<R, never, P> | null,
  changes: Effect.Effect<Stream.Stream<A>, never, R>,
  initial: A,
) {
  const owner = useMemo(() => Symbol(), [parent, layer, changes]);
  const session = useRef<{owner: symbol; app: Application<R>}>();
  const [attached, setAttached] = useState<symbol>();
  const [snapshot, set] = useState<{owner: symbol; state: A}>();
  useLayoutEffect(() => {
    setAttached(undefined);
    set(undefined);
    if (!layer) return;
    let live = true;
    const release = parent.mount(layer, app => {
      if (!live) return;
      session.current = {owner, app};
      setAttached(owner);
      app.dispatch(Effect.flatMap(changes, stream => Stream.runForEach(stream, state =>
        Effect.sync(() => { if (live && session.current?.app === app) set({owner, state}); }),
      )));
    });
    return () => {
      live = false;
      session.current = undefined;
      release();
    };
  }, [owner, parent, layer, changes]);

  const current = useCallback(() => session.current?.owner === owner ? session.current.app : undefined, [owner]);
  const dispatch = useCallback((command: Effect.Effect<void, never, R>) => current()?.dispatch(command), [current]);
  const execute = useCallback(<B, E>(command: Effect.Effect<B, E, R>) => {
    const app = current();
    return app?.execute(command).then(exit => current() === app ? exit : Exit.interrupt());
  }, [current]);
  const access = useCallback(<B>(command: Effect.Effect<B, never, R>) => current()?.access(command), [current]);
  return {ready: attached === owner, state: snapshot?.owner === owner ? snapshot.state : initial, dispatch, execute, access};
}

export function useService<R, A>(
  layer: Layer.Layer<R, never, Services> | null,
  changes: Effect.Effect<Stream.Stream<A>, never, R>,
  initial: A,
) {
  return useMounted(useServices(), layer, changes, initial);
}

export function usePlatformService<R, A>(
  layer: Layer.Layer<R, never, Platform> | null,
  changes: Effect.Effect<Stream.Stream<A>, never, R>,
  initial: A,
) {
  return useMounted(usePlatform(), layer, changes, initial);
}

import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {useCallback, useMemo} from 'react';
import {useService} from '../ui/useService';
import {browserSession} from './browserSession';
import type {Session} from './identity';
import {Sessions, SessionServices, sessionLayer} from './session';

const changes = Effect.map(Sessions, controller => controller.changes);

export function useSession(initial?: Session) {
  const layer = useMemo(() => Layer.provide(sessionLayer,
    Layer.succeed(SessionServices, browserSession(initial))), [initial]);
  const seed = useMemo(() => ({session: initial, failed: false}), [initial]);
  const {state, execute} = useService(layer, changes, seed);
  const run = useCallback(async (command: Effect.Effect<void, Error, Sessions>) => {
    const exit = await execute(command);
    if (exit?._tag === 'Failure') throw Cause.squash(exit.cause);
  }, [execute]);
  const refresh = useCallback((received?: Session) =>
    run(Effect.flatMap(Sessions, owner => owner.refresh(received))), [run]);
  const signOut = useCallback(() => run(Effect.flatMap(Sessions, owner => owner.signOut)), [run]);
  return {...state, refresh, signOut};
}

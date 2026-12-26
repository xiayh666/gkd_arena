import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo} from 'react';
import type {SceneDocument} from '../api';
import {useService} from '../ui/useService';
import {browserWebots, DesktopSession, idleDesktop} from './session';

const changes = Effect.map(DesktopSession, service => service.changes);

// Explicit compatibility entry only. The hosted editor never mounts it.
export function useDesktopWebots(project:string | undefined, saved:SceneDocument | null, dirty:boolean) {
  const layer = useMemo(() => project ? browserWebots(project) : null, [project]);
  const {state, ready, dispatch, execute} = useService(layer, changes, idleDesktop);
  const key = saved?.key, revision = saved?.revision;
  useLayoutEffect(() => {
    if (ready) dispatch(Effect.flatMap(DesktopSession, session =>
      session.select(!dirty && key && revision ? {key, revision} : undefined)));
  }, [dispatch, ready, key, revision, dirty]);
  const send = async (command:(session:DesktopSession['Service']) => Effect.Effect<void>) => {
    await execute(Effect.flatMap(DesktopSession, command));
  };
  const result = async <A,>(task:Effect.Effect<A, Error, DesktopSession>) => {
    const exit = await execute(task);
    if (!exit) throw Error('本机仿真已关闭。');
    if (exit._tag === 'Failure') throw Cause.squash(exit.cause);
    return exit.value;
  };
  return {
    ...state,
    control:(path:string, options:RequestInit) => result(state.control(path, options)),
    setDialog:(open:boolean) => dispatch(Effect.flatMap(DesktopSession, session => session.setDialog(open))),
    connect:() => send(session => session.connect()),
    start:(prepare:() => Promise<SceneDocument | undefined>) => send(session => session.start(prepare)),
    stop:() => send(session => session.stop(state.snapshot?.binding?.run)),
    program:(path:string, label:string) => send(session => session.program(state.control, path, label)),
    checkRuntime:() => result(Effect.flatMap(DesktopSession, session => session.checkRuntime(state.control))),
  };
}

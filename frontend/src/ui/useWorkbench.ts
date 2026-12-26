import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Stream from 'effect/Stream';
import {useCallback, useLayoutEffect, useRef, useState} from 'react';
import type {DeviceModel} from '../api';
import {Workbench, WorkbenchHost, initialSnapshot, workbenchLayer} from '../application/workbench';
import {workspaceContext} from '../application/workspace';
import {hosted, peer} from '../downloads/peer';
import {useNotifications} from './notifications';

export function useWorkbench(active: boolean) {
  const notify = useNotifications();
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const session = useRef<ManagedRuntime.ManagedRuntime<Workbench, never>>();
  useLayoutEffect(() => {
    if (!active) {
      setSnapshot(initialSnapshot);
      return;
    }
    const services = Layer.merge(
      Layer.succeedContext(workspaceContext),
      Layer.succeed(WorkbenchHost, hosted
        ? {mode: 'hosted', link: peer, notify}
        : {mode: 'local', hidden: () => document.hidden, notify}),
    );
    const runtime = ManagedRuntime.make(Layer.provide(workbenchLayer, services));
    session.current = runtime;
    const unsubscribe = runtime.runCallback(Effect.flatMap(Workbench, app =>
      Stream.runForEach(app.changes, value => Effect.sync(() => setSnapshot(value))),
    ));
    return () => {
      session.current = undefined;
      unsubscribe();
      void runtime.dispose();
    };
  }, [active, notify]);

  const refresh = useCallback(() => {
    session.current?.runFork(Effect.flatMap(Workbench, app => app.refresh));
  }, []);
  const retry = useCallback(() => {
    session.current?.runFork(Effect.flatMap(Workbench, app => app.retry));
  }, []);
  const replaceModels = useCallback((models: DeviceModel[]) => {
    session.current?.runFork(Effect.flatMap(Workbench, app => app.replaceModels(models)));
  }, []);
  const operate = useCallback(async (path: string, label: string) => {
    const result = await session.current?.runPromiseExit(Effect.flatMap(Workbench, app => app.operate(path, label)));
    return result?._tag === 'Success' && result.value;
  }, []);

  return {snapshot, refresh, retry, operate, replaceModels};
}

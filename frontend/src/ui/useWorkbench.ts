import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {useCallback, useMemo} from 'react';
import {useService} from './useService';
import type {DeviceModel} from '../api';
import {Workbench, WorkbenchHost, initialSnapshot, workbenchLayer} from '../application/workbench';
import {workspaceContext} from '../application/workspace';
import {hosted, peer} from '../downloads/peer';
import {useNotifications} from './notifications';

const changes = Effect.map(Workbench, app => app.changes);

export function useWorkbench(active: boolean) {
  const notify = useNotifications();
  const layer = useMemo(() => {
    if (!active) return null;
    const services = Layer.merge(
      Layer.succeedContext(workspaceContext),
      Layer.succeed(WorkbenchHost, hosted
        ? {mode: 'hosted', link: peer, notify}
        : {mode: 'local', hidden: () => document.hidden, notify}),
    );
    return Layer.provide(workbenchLayer, services);
  }, [active, notify]);
  const {state: snapshot, dispatch, execute} = useService(layer, changes, initialSnapshot);

  const refresh = useCallback(async () => {
    const result = await execute(Effect.flatMap(Workbench, app => app.refresh));
    return result?._tag === 'Success' ? result.value : undefined;
  }, [execute]);
  const retry = useCallback(() => {
    dispatch(Effect.flatMap(Workbench, app => app.retry));
  }, [dispatch]);
  const replaceModels = useCallback((models: DeviceModel[]) => {
    dispatch(Effect.flatMap(Workbench, app => app.replaceModels(models)));
  }, [dispatch]);
  const operate = useCallback(async (path: string, label: string) => {
    const result = await execute(Effect.flatMap(Workbench, app => app.operate(path, label)));
    return result?._tag === 'Success' && result.value;
  }, [execute]);

  return {snapshot, refresh, retry, operate, replaceModels};
}

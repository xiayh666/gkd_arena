import * as Effect from 'effect/Effect';
import {useCallback} from 'react';
import {useService} from './useService';
import {Workbench, initialSnapshot, sharedWorkbench} from '../application/workbench';
const changes = Effect.map(Workbench, app => app.changes);

export function useWorkbench(active: boolean) {
  const layer = active ? sharedWorkbench : null;
  const {state: snapshot, dispatch, execute} = useService(layer, changes, initialSnapshot);

  const refresh = useCallback(async () => {
    const result = await execute(Effect.flatMap(Workbench, app => app.refresh));
    return result?._tag === 'Success' ? result.value : undefined;
  }, [execute]);
  const retry = useCallback(() => {
    dispatch(Effect.flatMap(Workbench, app => app.retry));
  }, [dispatch]);
  return {snapshot, refresh, retry};
}

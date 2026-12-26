import * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo} from 'react';
import type {Catalog, Status} from '../api';
import {useService} from '../ui/useService';
import {useNotifications} from '../ui/notifications';
import {browserProject} from './browserProject';
import {idleSimulation, SimulationProject, type SimulationSource} from './project';

const changes = Effect.map(SimulationProject, project => project.changes);
const start = Effect.flatMap(SimulationProject, project => project.start());
const stop = Effect.flatMap(SimulationProject, project => project.stop());

export function useBrowserSimulation(editor: Omit<SimulationSource, 'catalog'>, catalog: Catalog | null, enabled: boolean) {
  const notify = useNotifications();
  const {workspace, saved, draft} = editor;
  const layer = useMemo(() => enabled ? browserProject(notify) : null, [enabled, notify, workspace?.id]);
  const {ready, state, dispatch, execute, access} = useService(layer, changes, idleSimulation);
  useLayoutEffect(() => {
    if (!ready) return;
    dispatch(Effect.flatMap(SimulationProject, project => project.update({workspace, saved, draft, catalog})));
  }, [ready, dispatch, workspace, saved, draft, catalog]);

  const session = enabled ? state.session : undefined;
  const scene: Status['scene'] = session && state.scene ? state.scene : {
    id:draft?.id ?? '', phase:'stopped', robots:[], physics_running:false, competition_enabled:false,
  };
  return {
    session, scene, locked: !!session && !session.closed,
    start: () => access(start) ?? false,
    stop: () => dispatch(stop),
    program: async (path:string, label:string) => {
      await execute(Effect.flatMap(SimulationProject, project => project.program(path, label)));
    },
  };
}

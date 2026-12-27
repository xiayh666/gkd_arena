import * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo} from 'react';
import type {Catalog, Status} from '../api';
import {useService} from '../ui/useService';
import {useNotifications} from '../ui/notifications';
import {browserProject} from './browserProject';
import type {MotorFault, MotorFaultCommand} from './motorFaults';
import {idleSimulation, SimulationProject, type SimulationSource} from './project';

const changes = Effect.map(SimulationProject, project => project.changes);
const checkCompatibility = Effect.flatMap(SimulationProject, project => project.checkCompatibility());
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
  const motorFault = async (request:MotorFaultCommand) => {
    if (session) await execute(Effect.flatMap(SimulationProject, project => project.motorFault(session, request)));
  };
  const scene: Status['scene'] = session && state.scene ? state.scene : {
    id:draft?.id ?? '', phase:'stopped', robots:[], physics_running:false, competition_enabled:false,
  };
  return {
    session, scene, locked: !!session && !session.closed,
    motorFaults: session?.motorFaults ? {
      states:session.motorFaults, pending:!!state.faultPending,
      set:(robot:string, motor:string, fault:MotorFault) => motorFault({op:'set', robot, motor, fault}),
      reset:() => motorFault({op:'reset'}),
    } : undefined,
    checkCompatibility: enabled && ready && !state.suspended && draft && saved && workspace && catalog
      ? () => dispatch(checkCompatibility) : undefined,
    start: () => access(start) ?? false,
    stop: () => dispatch(stop),
    program: async (path:string, label:string) => {
      await execute(Effect.flatMap(SimulationProject, project => project.program(path, label)));
    },
  };
}

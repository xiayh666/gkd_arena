import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import {useLayoutEffect, useReducer, useRef, useState} from 'react';
import type {Catalog, Status} from '../api';
import {lifetime} from '../core/lifetime';
import {run} from '../core/tasks';
import {useNotifications} from '../ui/notifications';
import {browserWorker, ProjectModules} from './engine';
import {openSimulation, type ProjectSimulation, type SimulationSource} from './project';
import type {BrowserSimulation} from './runtime';

export function useBrowserSimulation(editor: Omit<SimulationSource, 'catalog'>, catalog: Catalog | null, enabled: boolean) {
  const notify = useNotifications();
  const {workspace, saved, draft} = editor;
  const owner = useRef<ProjectSimulation>();
  const [active, setActive] = useState<BrowserSimulation>();
  const [, render] = useReducer(n => n + 1, 0);

  useLayoutEffect(() => {
    setActive(undefined);
    if (!enabled || !browserWorker || typeof Worker === 'undefined') return;
    return lifetime(Effect.gen(function*() {
      owner.current = yield* openSimulation({
        events: window, modules: () => new ProjectModules(), notify,
        changed(value) { setActive(value); render(); },
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => {
        owner.current = undefined;
      }));
    }));
  }, [enabled, workspace?.id, notify]);

  useLayoutEffect(() => {
    owner.current?.update({workspace, saved, draft, catalog});
  }, [enabled, workspace, saved, draft, catalog, notify]);

  const session = enabled ? active : undefined;
  const scene: Status['scene'] = session?.scene ?? {
    id: draft?.id ?? '', phase:'stopped', robots:[], physics_running:false, competition_enabled:false,
  };
  const program = async (path: string, label: string) => {
    const job = owner.current?.program(path, label);
    if (job) await run(Fiber.await(job));
  };
  return {
    session, scene, program, locked: !!session && !session.closed,
    start: () => owner.current?.start(),
    stop: () => owner.current?.stop(),
  };
}

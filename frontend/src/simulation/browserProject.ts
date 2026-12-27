import * as Effect from 'effect/Effect';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import {Navigation} from '../application/navigation';
import {WorkspaceSettings} from '../application/settings';
import {ResourceLink} from '../downloads/connection';
import {browserWorker, ProjectModules} from './engine';
import {SimulationHost, SimulationProject, simulationProjectLayer, type SimulationPorts} from './project';
import {browserDocument, BrowserSimulation} from './runtime';

export function browserProject(notify: SimulationPorts['notify']) {
  if (!browserWorker || typeof Worker === 'undefined') return null;
  const ports = Effect.gen(function*() {
    const resources = yield* ResourceLink;
    const settings = yield* WorkspaceSettings;
    const dispatch = yield* FiberSet.makeRuntime();
    return {
      events:window,
      modules:() => new ProjectModules(resources),
      compile:browserDocument,
      launch:(takeWorker, input, changed, failed) => new BrowserSimulation(takeWorker, input, changed, failed,
        settings.logLevel(), level => dispatch(settings.setLogLevel(level))),
      notify,
    } satisfies SimulationPorts;
  });
  return Layer.provideMerge(simulationNavigation, Layer.provide(simulationProjectLayer, Layer.effect(SimulationHost, ports)));
}

// A document reload is handled by pagehide. Only the application's router
// consults this guard. A paused run still owns the worker and must be stopped.
export const simulationNavigation = Layer.effectDiscard(Effect.gen(function*() {
  const navigation = yield* Navigation;
  const project = yield* SimulationProject;
  yield* navigation.guard(() => {
    const confirm = project.stopForNavigation();
    return confirm && {
      title: '停止仿真并离开？',
      message: '离开此页面会结束本次仿真，场景将恢复到初始姿态。',
      confirmLabel: '停止仿真并离开',
      confirm,
    };
  });
}));

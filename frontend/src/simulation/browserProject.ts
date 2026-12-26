import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {Navigation} from '../application/navigation';
import {ResourceLink} from '../downloads/connection';
import {browserWorker, ProjectModules} from './engine';
import {SimulationHost, SimulationProject, simulationProjectLayer, type SimulationPorts} from './project';
import {browserDocument, BrowserSimulation} from './runtime';

export function browserProject(notify: SimulationPorts['notify']) {
  if (!browserWorker || typeof Worker === 'undefined') return null;
  const ports = Effect.map(ResourceLink, (resources): SimulationPorts => ({
    events:window,
    modules:() => new ProjectModules(resources),
    compile:browserDocument,
    launch:(takeWorker, input, changed, failed) => new BrowserSimulation(takeWorker, input, changed, failed),
    notify,
  }));
  return Layer.provideMerge(simulationNavigation, Layer.provide(simulationProjectLayer, Layer.effect(SimulationHost, ports)));
}

// A document reload is handled by pagehide. Only the application's router
// consults this guard. A paused run still owns the worker and must be stopped.
export const simulationNavigation = Layer.effectDiscard(Effect.gen(function*() {
  const navigation = yield* Navigation;
  const project = yield* SimulationProject;
  yield* navigation.guard(() => project.running() ? '请先停止仿真，再切换页面。' : undefined);
}));

import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import type {Catalog, SceneDocument, SceneDraft, Workspace} from '../api';
import {listen} from '../core/lifetime';
import {asError, attempt, fromPromise} from '../core/tasks';
import {browserDocument, BrowserSimulation} from './runtime';

export interface SimulationSource {
  draft: SceneDraft | null;
  saved: SceneDocument | null;
  workspace: Workspace | null;
  catalog: Catalog | null;
}
interface Modules {
  createWorker(): Worker;
  prepareNavigation(): void;
  close(): void;
}
export interface SimulationHost {
  modules(): Modules;
  events: EventTarget;
  notify(message: string, severity?: 'error' | 'success'): void;
  changed(session?: BrowserSimulation): void;
}

function inputFor({draft, workspace, saved, catalog}: SimulationSource) {
  return draft && workspace && saved && catalog
    ? browserDocument({...saved, document:draft}, workspace, catalog)
    : undefined;
}

// One instance per project. Project modules outlive scene changes. A
// preloaded worker is either retired here or handed to exactly one run.
export function openSimulation(host: SimulationHost) {
  return Effect.gen(function*() {
    const preload = yield* FiberHandle.makeRuntime<never>();
    const prepare = yield* FiberHandle.makeRuntime<never>();
    const command = yield* FiberHandle.makeRuntime<never>();
    let modules: Modules | undefined;
    let idle: Worker | undefined;
    let active: BrowserSimulation | undefined;
    let source: SimulationSource | undefined;
    let suspended = false;
    const project = () => modules ??= host.modules();

    function discard() {
      idle?.terminate();
      idle = undefined;
    }
    function takeWorker() {
      const worker = idle ?? project().createWorker();
      idle = undefined;
      return worker;
    }
    function reserve() {
      if (idle || active || suspended) return;
      const worker = idle = project().createWorker();
      const retire = () => { if (idle === worker) discard(); };
      worker.onerror = event => { event.preventDefault(); retire(); };
      worker.onmessageerror = retire;
      worker.onmessage = ({data}) => { if (data.type === 'error') retire(); };
    }
    function warm() {
      if (active || suspended) return;
      preload(Effect.andThen(Effect.yieldNow, Effect.ignore(attempt(reserve))), {onlyIfMissing:true});
      prepare(Effect.delay(Effect.ignore(attempt(() => {
        if (!idle || !source) return;
        const input = inputFor(source);
        if (!input) return;
        idle.postMessage({type:'prepare', document:input.document});
        if (input.document.robots.some(robot => robot.lidar && robot.programs.includes('navigation')))
          project().prepareNavigation();
      })), 80));
    }
    function releaseRun() {
      const previous = active;
      active = undefined;
      previous?.close();
    }
    function stop() {
      releaseRun();
      host.changed();
      warm();
    }
    function update(next: SimulationSource) {
      const replaced = source && (source.draft !== next.draft || source.saved?.key !== next.saved?.key
        || source.workspace?.id !== next.workspace?.id);
      source = next;
      if (replaced && active) stop();
      else warm();
    }
    function start() {
      if (suspended || !source || (active && !active.closed)) return false;
      try {
        const input = inputFor(source);
        if (!input) return false;
        const simulation = new BrowserSimulation(takeWorker, input, () => {
          if (active === simulation) host.changed(simulation);
        }, message => host.notify(message, 'error'));
        active = simulation;
        host.changed(simulation);
        if (input.document.robots.some(robot => robot.programs.includes('observer')))
          host.notify('浏览器使用内置 CAN 采集，可在调试面板查看报文。');
        return true;
      } catch (error) {
        host.notify(asError(error).message || '浏览器仿真无法启动。', 'error');
        return false;
      }
    }
    function program(path: string, label: string) {
      const run = active;
      if (!run || run.closed) return;
      const task = fromPromise(signal => run.program(path, signal)).pipe(
        Effect.match({
          onSuccess: () => { if (active === run) host.notify(label + '完成', 'success'); },
          onFailure: error => { if (active === run) host.notify(error.message || '电控操作失败', 'error'); },
        }),
      );
      return command(task, {onlyIfMissing: true});
    }

    function suspend() {
      suspended = true;
      releaseRun();
      discard();
      modules?.close();
      modules = undefined;
    }
    yield* Effect.addFinalizer(() => Effect.sync(suspend));
    yield* listen(host.events, 'pagehide', () => { suspend(); host.changed(); });
    yield* listen(host.events, 'pageshow', () => {
      if (!suspended) return;
      suspended = false;
      warm();
    });
    return {start, stop, update, program};
  });
}
export type ProjectSimulation = Effect.Success<ReturnType<typeof openSimulation>>;

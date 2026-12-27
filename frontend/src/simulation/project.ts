import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type {Catalog, SceneDocument, SceneDraft, Status, Workspace} from '../api';
import {listen} from '../core/lifetime';
import {asError, fromPromise} from '../core/tasks';
import type {browserDocument, BrowserSimulation} from './runtime';
import type {MotorFaultCommand} from './motorFaults';

export interface SimulationSource {
  draft: SceneDraft | null;
  saved: SceneDocument | null;
  workspace: Workspace | null;
  catalog: Catalog | null;
}
export interface SimulationModules {
  createWorker(): Worker;
  prepareNavigation(): void;
  close(): void;
}
// The public run port deliberately excludes the browser worker and its pending
// requests. A host can supply an in-memory implementation without a DOM.
export type SimulationRun = Pick<BrowserSimulation, keyof BrowserSimulation>;
type Input = ReturnType<typeof browserDocument>;
export interface SimulationPorts {
  modules(): SimulationModules;
  readonly events: EventTarget;
  readonly compile: typeof browserDocument;
  launch(takeWorker: () => Worker, input: Input, changed: () => void, failed: (message: string) => void): SimulationRun;
  notify(message: string, severity?: 'error' | 'success'): void;
}
export class SimulationHost extends Context.Service<SimulationHost, SimulationPorts>()('arena/SimulationHost') {}

export class SimulationError extends Data.TaggedError('SimulationError')<{
  readonly stage: 'document' | 'preload' | 'start' | 'runtime' | 'program' | 'motorFault';
  readonly message: string;
}> {}
function problem(stage: SimulationError['stage'], reason: unknown) {
  return new SimulationError({stage, message:asError(reason).message || '浏览器仿真无法启动。'});
}

export interface SimulationSnapshot {
  readonly suspended: boolean;
  // The idle worker's acknowledgement has no draft identifier. We can
  // report dispatch, but cannot prove it prepared the latest edit.
  readonly preload: 'idle' | 'reserved' | 'preparing' | 'failed';
  readonly session?: SimulationRun;
  readonly scene?: Status['scene'];
  readonly programPending?: boolean;
  readonly faultPending?: boolean;
  readonly error?: SimulationError;
}
export const idleSimulation: SimulationSnapshot = {suspended:false, preload:'idle'};

const makeProject = Effect.gen(function*() {
  const host = yield* SimulationHost;
  const state = yield* SubscriptionRef.make<SimulationSnapshot>(idleSimulation);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (change: Partial<SimulationSnapshot>) =>
    SubscriptionRef.update(state, before => ({...before, ...change}));
  const callback = yield* FiberSet.makeRuntime();
  const preload = yield* FiberHandle.makeRuntime<never>();
  const prepare = yield* FiberHandle.makeRuntime<never>();
  const command = yield* FiberHandle.makeRuntime<never>();
  const faultCommand = yield* FiberHandle.makeRuntime<never>();
  let modules: SimulationModules | undefined;
  let idle: Worker | undefined;
  let active: SimulationRun | undefined;
  let source: SimulationSource | undefined;
  let disposed = false;
  const project = () => modules ??= host.modules();
  const compile = Effect.fn('Simulation.compile')(function*(input: SimulationSource) {
    const {draft, saved, workspace, catalog} = input;
    if (!draft || !saved || !workspace || !catalog) return;
    return yield* Effect.try({
      try: () => host.compile({...saved, document:draft}, workspace, catalog),
      catch: reason => problem('document', reason),
    });
  });
  const checkCompatibility = Effect.fn('Simulation.checkCompatibility')(function*() {
    if (disposed) return;
    const check = source && !current().suspended ? compile(source) : Effect.succeed(undefined);
    yield* Effect.match(check, {
      onFailure: error => host.notify(error.message, 'error'),
      onSuccess: input => input
        ? host.notify(input.requiresDamiaoDrives
          ? '装配检查通过，启动时将确认仿真模块是否支持达妙驱动配置。'
          : '当前草稿的模型和电控配置与浏览器仿真兼容。', 'success')
        : host.notify('场景草稿或机器人资料尚未就绪。', 'error'),
    });
  });

  function discard() {
    const worker = idle;
    idle = undefined;
    worker?.terminate();
  }
  function takeWorker() {
    const worker = idle ?? project().createWorker();
    idle = undefined;
    return worker;
  }
  const preloadFailed = (error: SimulationError) => Effect.suspend(() => {
    discard();
    return patch({preload:'failed', error});
  });
  const reserve = Effect.fn('Simulation.reserve')(function*() {
    if (idle || active || disposed || current().suspended) return;
    const worker = idle = yield* Effect.try({
      try: () => project().createWorker(), catch: reason => problem('preload', reason),
    });
    const retire = (message?: string) => {
      if (idle !== worker) return;
      callback(preloadFailed(new SimulationError({stage:'preload', message:message || '仿真预加载失败。'})));
    };
    worker.onerror = event => { event.preventDefault(); retire(event.message); };
    worker.onmessageerror = () => retire();
    worker.onmessage = ({data}) => {
      if (idle !== worker) return;
      if (data.type === 'error') retire(data.error);
    };
    yield* patch({preload:'reserved', error:undefined});
  });
  const prepareScene = Effect.fn('Simulation.prepare')(function*() {
    if (!idle || !source || active || disposed || current().suspended) return;
    const worker = idle;
    const input = yield* compile(source);
    if (!input) return;
    yield* patch({preload:'preparing', error:undefined});
    yield* Effect.try({
      try: () => {
        worker.postMessage({type:'prepare', document:input.document});
        if (idle === worker && input.document.robots.some(r => r.lidar && r.programs.includes('navigation')))
          project().prepareNavigation();
      },
      catch: reason => problem('preload', reason),
    });
  });
  function warm() {
    if (active || disposed || current().suspended) return;
    preload(Effect.andThen(Effect.yieldNow, Effect.catch(reserve(), preloadFailed)), {onlyIfMissing:true});
    prepare(Effect.delay(Effect.catch(prepareScene(), error =>
      error.stage === 'document' ? patch({preload:'failed', error}) : preloadFailed(error)), 80));
  }
  function cancelPreparation() {
    preload(Effect.void);
    prepare(Effect.void);
  }
  function releaseRun() {
    const previous = active;
    active = undefined;
    command(Effect.void);
    faultCommand(Effect.void);
    previous?.close();
  }
  function closeProject() {
    cancelPreparation();
    releaseRun();
    discard();
    modules?.close();
    modules = undefined;
  }

  const endRun = Effect.fn('Simulation.endRun')(function*(preloadNext: boolean) {
    if (disposed || current().suspended) return;
    releaseRun();
    yield* SubscriptionRef.set(state, idleSimulation);
    if (preloadNext) warm();
  });
  const stop = () => endRun(true);
  // A prompt may outlive its worker. A previous confirmation must never stop
  // a replacement run or warm a new worker while leaving the page.
  function stopForNavigation() {
    const expected = active;
    if (!expected || expected.closed) return;
    return Effect.gen(function*() {
      if (active && active !== expected && !active.closed)
        return yield* Effect.fail(Error('仿真已切换，请重新确认。'));
      if (active === expected && !expected.closed) yield* endRun(false);
      if (!expected.closed) return yield* Effect.fail(Error('未能停止仿真，请重试。'));
    });
  }
  const update = Effect.fn('Simulation.update')(function*(next: SimulationSource) {
    if (disposed) return;
    const projectChanged = source && source.workspace?.id !== next.workspace?.id;
    const replaced = source && (source.draft !== next.draft || source.saved?.key !== next.saved?.key);
    source = next;
    if (projectChanged) {
      closeProject();
      yield* SubscriptionRef.set(state, {...idleSimulation, suspended:current().suspended});
    } else if (replaced && active) return yield* stop();
    warm();
  });

  const launch = Effect.fn('Simulation.launch')(function*(input: Input) {
    cancelPreparation();
    let session: SimulationRun | undefined;
    const changed = () => {
      if (session && active === session) callback(patch({scene:session.scene}));
    };
    const failed = (message: string) => {
      if (!session || active !== session) return;
      command(Effect.void);
      faultCommand(Effect.void);
      callback(patch({error:new SimulationError({stage:'runtime', message}), programPending:false, faultPending:false}));
      host.notify(message, 'error');
    };
    session = yield* Effect.try({
      try: () => host.launch(takeWorker, input, changed, failed),
      catch: reason => problem('start', reason),
    });
    active = session;
    yield* SubscriptionRef.set(state, {...idleSimulation, session, scene:session.scene});
    if (session.error) failed(session.error);
    if (session.closed) return false;
    if (input.document.robots.some(robot => robot.programs.includes('observer')))
      host.notify('浏览器使用内置 CAN 采集，可在调试面板查看报文。');
    return true;
  });
  // Launch must return synchronously so one operator action can also open
  // the appropriate dock. Loading the executable stays in the worker.
  const start = Effect.fn('Simulation.start')(function*() {
    if (disposed || current().suspended || !source || (active && !active.closed)) return false;
    const task = Effect.flatMap(compile(source), input => input ? launch(input) : Effect.succeed(false));
    return yield* Effect.catch(task, error => Effect.gen(function*() {
      host.notify(error.message, 'error');
      yield* patch({error, preload:'failed'});
      return false;
    }));
  });

  const program = Effect.fn('Simulation.program')(function*(path: string, label: string) {
    const session = active;
    if (!session || session.closed || current().programPending) return;
    yield* patch({programPending:true, error:undefined});
    const request = fromPromise(signal => session.program(path, signal)).pipe(
      Effect.mapError(reason => problem('program', reason)),
      Effect.matchEffect({
        onSuccess: () => {
          if (active !== session || session.closed) return Effect.void;
          host.notify(label + '完成', 'success');
          return patch({programPending:false, scene:session.scene});
        },
        onFailure: error => {
          if (active !== session || session.closed) return Effect.void;
          host.notify(error.message, 'error');
          return patch({programPending:false, error});
        },
      }),
    );
    yield* Fiber.await(command(request));
  });

  const motorFault = Effect.fn('Simulation.motorFault')(function*(session:SimulationRun, request:MotorFaultCommand) {
    if (active !== session || session.closed || !session.motorFaults || current().faultPending) return;
    yield* patch(current().error?.stage === 'motorFault' ? {faultPending:true,error:undefined} : {faultPending:true});
    const send = fromPromise(signal => session.motorFault(request, signal)).pipe(
      Effect.mapError(reason => problem('motorFault', reason)),
      Effect.matchEffect({
        onSuccess: () => active === session && !session.closed ? patch({faultPending:false}) : Effect.void,
        onFailure: error => {
          if (active !== session || session.closed) return Effect.void;
          host.notify(error.message, 'error');
          return patch({faultPending:false, error});
        },
      }),
    );
    yield* Fiber.await(faultCommand(send));
  });

  const suspend = Effect.fn('Simulation.suspend')(function*() {
    if (disposed || current().suspended) return;
    closeProject();
    yield* SubscriptionRef.set(state, {...idleSimulation, suspended:true});
  });
  const restore = Effect.fn('Simulation.restore')(function*() {
    if (disposed || !current().suspended) return;
    yield* SubscriptionRef.set(state, idleSimulation);
    warm();
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => { disposed = true; closeProject(); }));
  yield* listen(host.events, 'pagehide', () => { callback(suspend()); });
  yield* listen(host.events, 'pageshow', () => { callback(restore()); });
  const running = () => !!active && !active.closed;
  return {changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state), running, update, checkCompatibility, start, stop, stopForNavigation, program, motorFault};
});

export class SimulationProject extends Context.Service<SimulationProject, Effect.Success<typeof makeProject>>()('arena/SimulationProject') {}
export const simulationProjectLayer = Layer.effect(SimulationProject, makeProject);

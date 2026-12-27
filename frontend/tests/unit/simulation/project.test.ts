import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import {TestClock} from 'effect/testing';
import {expect, test, vi} from 'vitest';
import {SimulationHost, SimulationProject, simulationProjectLayer,
  type SimulationPorts, type SimulationRun, type SimulationSnapshot} from '@/simulation/project';
import {infantryScene} from '../../fixtures/simulation';
import {SimulationConsole} from '@/simulation/console';

function source(id = 'first') {
  const {editor, catalog} = infantryScene(id);
  return {...editor, catalog};
}

function fixture() {
  const events = new EventTarget();
  const notify = vi.fn(), close = vi.fn(), prepareNavigation = vi.fn();
  const workers: {postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn>}[] = [];
  const calls: AbortSignal[] = [];
  const failed: ((message:string)=>void)[] = [];
  const changed: (()=>void)[] = [];
  const host: SimulationPorts = {
    events, notify,
    modules:() => ({
      createWorker:() => {
        const worker = {postMessage:vi.fn(), terminate:vi.fn()};
        workers.push(worker);
        return worker as unknown as Worker;
      },
      close, prepareNavigation,
    }),
    compile(doc, _workspace, catalog) {
      if (doc.document.id === 'invalid') throw Error('model unavailable');
      return {
        catalog, document:{...doc.document, robots:doc.document.robots.map(instance => ({
          ...instance, version:'1', definition:'infantry', control:'roboctrl' as const,
          lidar:true, denoise:false, motors:[], programs:['roboctrl','navigation'],
        }))},
      };
    },
    launch(take, input, change, fail): SimulationRun {
      const worker = take();
      changed.push(change);
      failed.push(fail);
      let closed = false;
      return {
        input, generation:String(workers.length), error:undefined, paused:false,
        get closed() { return closed; },
        scene:{id:input.document.id, phase:'running', competition_enabled:false, physics_running:true, robots:[]},
        close() { if (!closed) worker.terminate(); closed = true; },
        response:vi.fn(), check:vi.fn(), togglePause:vi.fn(), subscribe:vi.fn(),
        logs:new SimulationConsole(), motorFaults:[], motorFault:vi.fn(),
        program:(path, signal) => {
          calls.push(signal!);
          if (path === 'invalid') return Promise.reject(Error('invalid operation'));
          return new Promise<void>(() => {});
        },
      };
    },
  };
  const compile = vi.spyOn(host, 'compile');
  const layer = Layer.provide(simulationProjectLayer, Layer.succeed(SimulationHost, host));
  const run = (action: Effect.Effect<void, never, SimulationProject>) =>
    Effect.runPromise(action.pipe(Effect.provide(layer), Effect.provide(TestClock.layer())));
  return {run, events, workers, prepareNavigation, close, calls, failed, changed, notify, compile};
}

test('compatibility checks wait for the complete source and never acquire a worker', async () => {
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const project = yield* SimulationProject;
    yield* project.checkCompatibility();
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('尚未就绪'), 'error');
    expect(f.workers).toHaveLength(0);
    yield* project.update({...source(), catalog:null});
    yield* project.checkCompatibility();
    expect(f.notify).toHaveBeenCalledTimes(2);
    expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining('尚未就绪'), 'error');
    expect(f.compile).not.toHaveBeenCalled();
    expect(project.running()).toBe(false);
  }));
});

test('compatibility checks compile the current edits without replacing the preloaded worker or the run', async () => {
  const f = fixture();
  await f.run(Effect.gen(function*() {
    const project = yield* SimulationProject;
    const original = source();
    yield* project.update(original);
    yield* TestClock.adjust(100);
    const worker = f.workers[0];
    const prepared = yield* project.snapshot;
    const draft = {...original.draft, id:'invalid', robots:original.draft.robots.map(r => ({...r, programs:['custom']}))};
    yield* project.update({...original, draft});
    yield* project.checkCompatibility();
    expect(f.compile).toHaveBeenLastCalledWith({...original.saved, document:draft}, original.workspace, original.catalog);
    expect(f.notify).toHaveBeenCalledExactlyOnceWith('model unavailable', 'error');
    expect(yield* project.snapshot).toBe(prepared);
    expect(project.running()).toBe(false);
    yield* project.update(original);
    yield* project.checkCompatibility();
    expect(f.notify).toHaveBeenLastCalledWith('当前草稿的模型和电控配置与浏览器仿真兼容。', 'success');
    expect(yield* project.snapshot).toBe(prepared);
    expect(f.changed).toHaveLength(0);
    expect(yield* project.start()).toBe(true);
    const running = yield* project.snapshot;
    yield* project.checkCompatibility();
    expect(yield* project.snapshot).toBe(running);
    expect(project.running()).toBe(true);
    expect(f.changed).toHaveLength(1);
    expect(f.workers).toHaveLength(1);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(f.prepareNavigation).toHaveBeenCalledOnce();
  }));
});

test('the layer prepares only the last scene and hands its worker to one explicit start',async()=>{
  const f = fixture();
  const history:SimulationSnapshot[] = [];
  await f.run(Effect.gen(function*() {
    const project = yield* SimulationProject;
    yield* Effect.forkChild(Stream.runForEach(project.changes, value => Effect.sync(() => {history.push(value);})),
      {startImmediately:true});
    yield* project.update(source());
    yield* TestClock.adjust(40);
    yield* project.update(source('latest'));
    yield* TestClock.adjust(80);
    expect(f.workers).toHaveLength(1);
    expect(f.workers[0].postMessage).toHaveBeenCalledExactlyOnceWith({
      type:'prepare',document:expect.objectContaining({id:'latest'}),
    });
    expect(f.prepareNavigation).toHaveBeenCalledOnce();
    expect((yield* project.snapshot).preload).toBe('preparing');
    expect(yield* project.start()).toBe(true);
    expect(yield* project.start()).toBe(false);
    expect(f.workers).toHaveLength(1);
    expect((yield* project.snapshot).scene?.id).toBe('latest');
    yield* project.stop();
    expect((yield* project.snapshot).session).toBeUndefined();
    expect(f.workers[0].terminate).toHaveBeenCalledOnce();
    yield* Effect.yieldNow;
    expect(history.some(state=>state.scene?.id==='latest')).toBe(true);
  }));
  expect(f.close).toHaveBeenCalledOnce();
});

test('invalid drafts are silent during preloading, fail explicitly on start and recover on replacement',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*(){
    const project=yield* SimulationProject;
    yield* project.update(source('invalid'));
    yield* TestClock.adjust(100);
    expect((yield* project.snapshot).error).toMatchObject({_tag:'SimulationError',stage:'document'});
    expect(f.notify).not.toHaveBeenCalled();
    expect(yield* project.start()).toBe(false);
    expect(f.notify).toHaveBeenCalledExactlyOnceWith('model unavailable','error');
    yield* project.update(source('fixed'));
    expect(yield* project.start()).toBe(true);
    expect((yield* project.snapshot).error).toBeUndefined();
  }));
});

test('program ownership ends on stop and pagehide, even without a cooperative worker',async()=>{
  const f = fixture();
  await f.run(Effect.gen(function*(){
    const project=yield* SimulationProject;
    yield* project.update(source());
    yield* project.start();
    const first=yield* Effect.forkChild(project.program('restart','restart'), {startImmediately:true});
    yield* project.program('duplicate','duplicate');
    expect(f.calls).toHaveLength(1);
    yield* project.stop();
    yield* Fiber.join(first);
    expect(f.calls[0].aborted).toBe(true);
    yield* project.start();
    f.changed[0]();
    f.failed[0]('retired');
    expect(f.notify).not.toHaveBeenCalled();
    yield* project.program('invalid','invalid');
    expect((yield* project.snapshot).error).toMatchObject({stage:'program',message:'invalid operation'});
    const second=yield* Effect.forkChild(project.program('restart','restart'), {startImmediately:true});
    f.events.dispatchEvent(new Event('pagehide'));
    yield* Fiber.join(second);
    expect(f.calls[2].aborted).toBe(true);
    expect((yield* project.snapshot).suspended).toBe(true);
    expect(yield* project.start()).toBe(false);
    expect(f.close).toHaveBeenCalledOnce();
    f.events.dispatchEvent(new Event('pageshow'));
    expect((yield* project.snapshot).session).toBeUndefined();
    expect(f.notify).toHaveBeenCalledOnce();
  }));
});

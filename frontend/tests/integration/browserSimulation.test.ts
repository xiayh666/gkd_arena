import * as Effect from 'effect/Effect';
import { act, cleanup, renderHook } from '../fixtures/render';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Navigation } from '@/application/navigation';
import { useBrowserSimulation } from '@/simulation/useBrowserSimulation';
import { useServices } from '@/ui/Application';
import { driveScene, infantryScene, registeredDriveScene } from '../fixtures/simulation';

// Only the Worker boundary is fake. The hook builds the real document and
// starts BrowserSimulation, including its command queue and lifetime rules.
const modules = vi.hoisted(() => ({
  prepareNavigation: vi.fn(),
  close: vi.fn(),
}));
vi.mock('@/simulation/worker-files', async () => {
  const { controllers } = await import('@/simulation/site-files');
  return {
    controllers,
    workerURL: (name: string) => '/test/' + name + '.js',
    ProjectModules: class {
      createWorker() { return new Worker('/test/mujoco.js'); }
      prepareNavigation = modules.prepareNavigation;
      close = modules.close;
    },
  };
});

const workers: TestWorker[] = [];
class TestWorker {
  onmessage?: (event: MessageEvent) => void;
  postMessage = vi.fn();
  terminate = vi.fn();

  constructor() { workers.push(this); }

  emit(data: unknown) {
    act(() => this.onmessage?.(new MessageEvent('message', { data })));
  }

  firstFrame() {
    this.emit({ type: 'frame', poses: [{ id: 'infantry-1', program: true }] });
  }
}

function open(initialProps = infantryScene()) {
  return renderHook(
    ({ editor, catalog }) => {
      const navigation = useServices().read(Navigation);
      return {...useBrowserSimulation(editor, catalog, true), navigation};
    },
    { initialProps },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', TestWorker);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  workers.length = 0;
});

function faultScene() {
  const scene = infantryScene();
  scene.catalog.robots[0].motors.push({name:'left', model:'wheel', joint:'axis', bus:'can0', id:1});
  return scene;
}

test.each([{type:'ready'}, {type:'ready', damiaoDrives:1}, {type:'frame', poses:[]}])(
  'a drive copy cannot run if the worker omits the drive capability (%j)', first => {
    const {result} = open(driveScene());
    act(() => { expect(result.current.start()).toBe(true); });
    const worker = workers[0];
    worker.emit(first);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(result.current.session?.error).toContain('达妙驱动配置');
    expect(result.current.scene.phase).toBe('failed');
    expect(result.current.locked).toBe(false);
    expect(result.current.navigation.blocked('/projects/project', '/robots')).toBeUndefined();
    worker.emit({type:'ready', damiaoDrives:true});
    worker.firstFrame();
    expect(result.current.scene.phase).toBe('failed');
  },
);

const heavyScenes = [{source:'published', makeScene:driveScene}, {source:'registered', makeScene:registeredDriveScene}];
test.each(heavyScenes)('$source Heavy drive settings survive preloading, launch and an acknowledged first frame', async ({makeScene}) => {
  const scene = makeScene();
  const {result} = open(scene);
  await act(() => vi.advanceTimersByTimeAsync(100));
  const worker = workers[0];
  const prepared = worker.postMessage.mock.calls[0][0].document;
  expect(prepared.robots[0].motors[0].drive.control_mode).toBe('mit');
  expect(prepared.robots[1].motors[0].drive).toEqual({control_mode:'position_force', servo:{position_kp:12, velocity_ki:0}});
  act(() => { expect(result.current.start()).toBe(true); });
  expect(worker.postMessage.mock.calls[1][0].robots).toEqual(prepared.robots);
  worker.emit({type:'ready', damiaoDrives:true, motorFaults:1});
  expect(result.current.scene.phase).toBe('starting');
  worker.emit({type:'frame', poses:[{id:'base', program:true}, {id:'copy', program:true}]});
  expect(result.current.scene.phase).toBe('running');
  expect(result.current.motorFaults).toBeDefined();
  expect(worker.terminate).not.toHaveBeenCalled();
});

test.each(heavyScenes)('a legacy worker still starts an unmodified $source Heavy with its original MIT mode', ({makeScene}) => {
  const scene = makeScene();
  scene.editor.draft.robots.splice(1);
  const {result} = open(scene);
  act(() => { expect(result.current.start()).toBe(true); });
  workers[0].emit({type:'ready'});
  workers[0].emit({type:'frame', poses:[{id:'base', program:true}]});
  expect(result.current.scene.phase).toBe('running');
});

test('log preferences apply on startup and never post to retired workers', () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage',{getItem:(key:string) => key === 'arena.console.log-level.v1' ? 'warn' : null, setItem});
  const {result} = open();
  act(() => { result.current.start(); });
  const logs = result.current.session!.logs;
  expect(logs.snapshot().level).toBe('warn');
  expect(workers[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({logLevel:'warn'}));
  const sent = workers[0].postMessage.mock.calls.length;
  logs.setLogLevel?.('debug');
  logs.setLogLevel?.('debug');
  expect(logs.snapshot().level).toBe('debug');
  expect(workers[0].postMessage).toHaveBeenLastCalledWith({type:'log-level', level:'debug'});
  expect(workers[0].postMessage).toHaveBeenCalledTimes(sent + 1);
  expect(setItem).toHaveBeenCalledWith('arena.console.log-level.v1','debug');
  act(() => { result.current.stop(); });
  const afterStop = workers[0].postMessage.mock.calls.length;
  logs.setLogLevel?.('warn');
  expect(workers[0].postMessage).toHaveBeenCalledTimes(afterStop);
  act(() => { result.current.start(); });
  expect(result.current.session!.logs.snapshot().level).toBe('debug');
  expect(workers[1].postMessage).toHaveBeenCalledWith(expect.objectContaining({logLevel:'debug'}));
});

test('worker output is delivered during startup and pause, independently of scene updates', async () => {
  const {result} = open();
  act(() => { result.current.start(); });
  const worker = workers[0];
  const run = result.current.session!;
  const notify = vi.fn();
  const unsubscribe = run.logs.subscribe(notify);
  const packet = {type:'control-log', robot:'infantry-1', stream:'stdout', text:'x'.repeat(4200) + ' end'};
  const starting = result.current.scene;
  worker.emit({...packet, robot:'not-in-this-scene'});
  worker.emit({...packet, stream:'other'});
  worker.emit({...packet, text:null});
  worker.emit(packet);
  await act(() => vi.advanceTimersByTimeAsync(51));
  expect(notify).toHaveBeenCalledOnce();
  expect(run.logs.snapshot().output.map(line => line.text)).toEqual([packet.text]);
  expect(result.current.scene).toBe(starting);
  worker.firstFrame();
  act(() => run.togglePause());
  const paused = result.current.scene;
  worker.emit({...packet, stream:'warning', text:'expired input'});
  worker.emit({...packet, stream:'stderr', text:'warning in controller'});
  await act(() => vi.advanceTimersByTimeAsync(51));
  expect(notify).toHaveBeenCalledTimes(2);
  expect(run.logs.snapshot().diagnostics.map(line => line.text)).toEqual(['expired input']);
  expect(run.logs.snapshot().output.map(line => line.text)).toEqual([packet.text, 'warning in controller']);
  expect(result.current.scene).toBe(paused);
  unsubscribe();
  act(() => { result.current.stop(); });
  worker.emit(packet);
  expect(run.logs.snapshot().output).toHaveLength(2);
});

test('motor faults require a live, capable worker and never route through the robot API', async () => {
  const {result} = open(faultScene());
  expect(result.current.motorFaults).toBeUndefined();
  act(() => { result.current.start(); });
  workers[0].emit({type:'ready'});
  workers[0].firstFrame();
  expect(result.current.motorFaults).toBeUndefined();
  const session = result.current.session!;
  const count = workers[0].postMessage.mock.calls.length;
  await expect(session.motorFault({op:'reset'}, new AbortController().signal)).rejects.toThrow('未提供');
  await expect(session.response('/api/v1/robots/infantry-1/motor-faults', {method:'POST'})).rejects.toThrow('未提供');
  expect(workers[0].postMessage).toHaveBeenCalledTimes(count);
});

test('the fault panel shows acknowledged state only, even while paused, and closes with its session', async () => {
  const {result} = open(faultScene());
  act(() => { result.current.start(); });
  const worker = workers[0];
  worker.emit({type:'ready', motorFaults:1});
  expect(result.current.motorFaults).toBeUndefined();
  worker.firstFrame();
  act(() => result.current.session!.togglePause());
  const control = result.current.motorFaults!;
  const entry = {robot:'infantry-1', motor:'left', fault:'communicationLoss'} as const;
  let request!:Promise<void>;
  act(() => { request = control.set(entry.robot, entry.motor, entry.fault); });
  const message = worker.postMessage.mock.calls.at(-1)![0];
  expect(message).toMatchObject({type:'motor-faults', body:{op:'set', ...entry}});
  expect(result.current.motorFaults).toMatchObject({pending:true, states:[]});
  const sent = worker.postMessage.mock.calls.length;
  await act(async () => { await control.reset(); });
  expect(worker.postMessage).toHaveBeenCalledTimes(sent);
  await act(async () => {
    worker.emit({type:'motor-faults', seq:message.seq, result:[entry]});
    await request;
  });
  expect(result.current.motorFaults).toMatchObject({pending:false, states:[entry]});
  act(() => { request = control.reset(); });
  const reset = worker.postMessage.mock.calls.at(-1)![0];
  expect(reset).toMatchObject({type:'motor-faults', body:{op:'reset'}});
  await act(async () => {
    worker.emit({type:'motor-faults', seq:reset.seq, result:[]});
    await request;
  });
  worker.emit({type:'motor-faults', seq:message.seq, result:[entry]});
  expect(result.current.motorFaults).toMatchObject({pending:false, states:[]});
  act(() => { request = control.set(entry.robot, entry.motor, 'powerLoss'); });
  const last = worker.postMessage.mock.calls.at(-1)![0];
  await act(async () => { result.current.stop(); await request; });
  expect(result.current.motorFaults).toBeUndefined();
  act(() => { result.current.start(); });
  const replacement = workers[1];
  replacement.emit({type:'ready', motorFaults:1});
  replacement.firstFrame();
  const before = replacement.postMessage.mock.calls.length;
  worker.emit({type:'motor-faults', seq:last.seq, result:[entry]});
  await act(async () => { await control.set(entry.robot, entry.motor, 'frameError'); });
  expect(replacement.postMessage).toHaveBeenCalledTimes(before);
  expect(result.current.motorFaults).toMatchObject({pending:false, states:[]});
});

test('fault requests reject unknown motors and inconsistent worker reports', async () => {
  const {result} = open(faultScene());
  act(() => { result.current.start(); });
  const worker = workers[0];
  worker.emit({type:'ready', motorFaults:1});
  worker.firstFrame();
  const session = result.current.session!;
  const signal = new AbortController().signal;
  const command = {op:'set', robot:'infantry-1', motor:'left', fault:'powerLoss'} as const;
  const before = worker.postMessage.mock.calls.length;
  await expect(session.motorFault({...command, motor:'missing'}, signal)).rejects.toThrow('没有');
  expect(worker.postMessage).toHaveBeenCalledTimes(before);
  const failure = expect(session.motorFault(command, signal)).rejects.toThrow('无法确认');
  const {seq} = worker.postMessage.mock.calls.at(-1)![0];
  worker.emit({type:'motor-faults', seq, result:[{...command,robot:'missing'}]});
  await failure;
  expect(result.current.motorFaults?.states).toEqual([]);
});

test.each(['stop', 'pagehide'])('navigation locks inside the start action, stays locked while paused and unlocks on %s', release => {
  const {result} = open();
  const {navigation, start, stop} = result.current;
  const path = '/projects/project';
  const leave = () => navigation.blocked(path, '/robots');
  const reason = '停止仿真并离开？';
  expect(leave()).toBeUndefined();
  act(() => {
    expect(start()).toBe(true);
    // No render, timer or worker reply has happened since the button action.
    expect(leave()?.title).toBe(reason);
    expect(navigation.blocked(path, '/projects/other')?.title).toBe(reason);
    expect(navigation.blocked(path, path)).toBeUndefined();
  });
  workers[0].firstFrame();
  const run = result.current.session!;
  act(() => {
    run.togglePause();
    expect(run.paused).toBe(true);
    expect(leave()?.title).toBe(reason);
    if (release === 'stop') stop();
    else window.dispatchEvent(new Event('pagehide'));
    expect(run.closed).toBe(true);
    expect(leave()).toBeUndefined();
  });
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  if (release === 'pagehide') {
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    expect(leave()).toBeUndefined();
  }
});

test('a rejected start cannot leave a navigation guard active', () => {
  const invalid = infantryScene();
  invalid.editor.draft.robots[0].template = 'missing';
  const {result} = open(invalid);
  const {navigation, start} = result.current;
  act(() => {
    expect(start()).toBe(false);
    expect(navigation.blocked('/projects/project', '/resources')).toBeUndefined();
  });
});

test('a retired project cannot lock navigation again or release a replacement guard', () => {
  const {result, rerender, unmount} = open();
  const previous = result.current;
  const leave = () => previous.navigation.blocked('/projects/project', '/devices');
  act(() => { expect(previous.start()).toBe(true); });
  expect(leave()).toBeTruthy();
  const next = infantryScene();
  next.editor.workspace.id = 'replacement';
  rerender(next);
  expect(result.current.navigation).toBe(previous.navigation);
  expect(leave()).toBeUndefined();
  act(() => {
    expect(previous.start()).toBe(false);
    expect(result.current.start()).toBe(true);
    previous.stop();
    expect(leave()).toBeTruthy();
  });
  workers[1].emit({type:'error', error:'worker failed'});
  expect(leave()).toBeUndefined();
  act(() => { expect(result.current.start()).toBe(true); });
  expect(leave()).toBeTruthy();
  unmount();
  expect(leave()).toBeUndefined();
});

test('navigation reads each running footprint and rejects a forged scale without blocking stop', async () => {
  const scene = infantryScene('patrol', ['roboctrl', 'navigation']);
  const robots = scene.editor.draft.robots;
  robots.push({...robots[0], id:'large', scale:[2,2,2]}, {...robots[0], id:'oversize', scale:[6,6,6]});
  const {result} = open(scene);
  act(() => { result.current.start(); });
  const worker = workers[0];
  worker.emit({type:'frame', poses:robots.map(({id}) => ({id, program:true, navigation:'running'}))});
  const run = result.current.session!;
  const url = (robot:string) => '/api/v1/robots/' + robot + '/navigation';
  const latest = () => worker.postMessage.mock.calls.at(-1)![0];
  for (const {id, scale} of robots) {
    const pending = run.response(url(id));
    expect(latest()).toMatchObject({type:'navigation', robot:id});
    worker.emit({seq:latest().seq, result:'{"state":"tracking"}'});
    const body = await (await pending).json();
    expect(body).toMatchObject({available:true, runtime_generation:run.generation, snapshot:{state:'tracking'}});
    if (scale) expect(body.robot_scale).toBe(scale[0]);
    else expect(body).not.toHaveProperty('robot_scale');
  }

  const post = (robot:string, enabled:boolean, radius:number, extra = {}) => run.response(url(robot) + '/mission', {
    method:'POST', body:JSON.stringify({runtime_generation:run.generation, enabled, robot_scale:1,
      config:{radius, corridor:5}, ...extra}),
  });
  const sent = worker.postMessage.mock.calls.length;
  await expect(post('large', true, .38)).rejects.toThrow('0.76');
  await expect(post('large', true, .75, {expected_mission_id:'active', expected_config_revision:1})).rejects.toThrow('0.76');
  await expect(post('oversize', true, 2)).rejects.toThrow('2 m');
  expect(worker.postMessage).toHaveBeenCalledTimes(sent);

  const accepted = post('large', true, .76);
  expect(latest()).toMatchObject({type:'mission', robot:'large', body:{enabled:true, config:{radius:.76}}});
  worker.emit({seq:latest().seq, result:{id:'active', config_revision:0}});
  await expect((await accepted).json()).resolves.toMatchObject({id:'active'});
  const stopped = post('oversize', false, 0);
  expect(latest()).toMatchObject({type:'mission', robot:'oversize', body:{enabled:false}});
  worker.emit({seq:latest().seq, result:{enabled:false}});
  await expect((await stopped).json()).resolves.toEqual({enabled:false});
});

test('prepares only the latest draft and requests navigation only when selected', async () => {
  const { result, rerender } = open();
  await act(() => vi.advanceTimersByTimeAsync(40));
  rerender(infantryScene('second'));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(workers).toHaveLength(1);
  expect(workers[0].postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'prepare', document: expect.objectContaining({ id: 'second' }),
  });
  expect(modules.prepareNavigation).not.toHaveBeenCalled();
  rerender(infantryScene('third', ['roboctrl', 'navigation']));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(modules.prepareNavigation).toHaveBeenCalledTimes(1);
  expect(result.current.scene.phase).toBe('stopped');
  expect(result.current.locked).toBe(false);
  expect(result.current.navigation.blocked('/projects/project', '/devices')).toBeUndefined();
});

test('takes the preloaded worker once, retires it on stop and ignores late frames', async () => {
  const { result } = open();
  await act(() => vi.advanceTimersByTimeAsync(100));
  const first = workers[0];
  act(() => {
    result.current.start();
    result.current.start();
  });
  expect(workers).toHaveLength(1);
  expect(first.postMessage).toHaveBeenCalledTimes(2); // prepare + start
  expect(result.current.scene.phase).toBe('starting');
  first.firstFrame();
  const previous = result.current.session!;
  expect(result.current.scene.physics_running).toBe(true);
  act(() => result.current.stop());
  expect(first.terminate).toHaveBeenCalledTimes(1);
  expect(result.current.locked).toBe(false);
  act(() => { result.current.start(); });
  expect(workers).toHaveLength(2);
  expect(result.current.session!.generation).not.toBe(previous.generation);
  first.firstFrame();
  expect(result.current.scene.phase).toBe('starting');
  workers[1].firstFrame();
  expect(result.current.scene.phase).toBe('running');
});

test('retries failed preloading on start and closes the run and modules on page exit', async () => {
  const { result, unmount } = open();
  await act(() => vi.advanceTimersByTimeAsync(100));
  workers[0].emit({ type: 'error', error: 'offline' });
  expect(workers[0].terminate).toHaveBeenCalledTimes(1);
  act(() => { result.current.start(); });
  workers[1].firstFrame();
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(workers[1].terminate).toHaveBeenCalledTimes(1);
  expect(result.current.locked).toBe(false);
  expect(result.current.scene.phase).toBe('stopped');
  unmount();
  expect(modules.close).toHaveBeenCalledTimes(1);
  expect(workers[1].terminate).toHaveBeenCalledTimes(1);
});

test('a replacement scene rejects pending requests and cannot reuse the old CAN generation', async () => {
  const { result, rerender } = open();
  act(() => { result.current.start(); });
  workers[0].firstFrame();
  const previous = result.current.session!;
  const url = '/api/v1/robots/infantry-1/can/' + previous.generation + '/0';
  const pending = expect(previous.response(url)).rejects.toThrow('仿真已停止');
  rerender(infantryScene('next'));
  await pending;
  expect(workers[0].terminate).toHaveBeenCalledTimes(1);
  expect(result.current.scene.id).toBe('next');
  act(() => { result.current.start(); });
  workers[1].firstFrame();
  await expect(result.current.session!.response(url)).rejects.toThrow('当前仿真未提供此接口');
  expect(workers[1].postMessage).toHaveBeenCalledTimes(1);
});

test('a CAN acknowledgement during project disposal cannot escape the retired generation', async () => {
  const {result, unmount} = open();
  act(() => { result.current.start(); });
  workers[0].firstFrame();
  const run = result.current.session!;
  const pending = run.response('/api/v1/robots/infantry-1/can/' + run.generation + '/0');
  const {seq} = workers[0].postMessage.mock.calls.at(-1)![0];
  workers[0].emit({seq, result:{cursor:1, rows:[], dropped:0}});
  unmount();
  await expect(pending).rejects.toThrow('仿真已停止');
  expect(workers[0].terminate).toHaveBeenCalledOnce();
});

test('runtime failure retires the worker and a new explicit start is independent', () => {
  const {result} = open();
  act(() => { result.current.start(); });
  const failed = workers[0];
  failed.emit({type:'error', error:'worker failed'});
  expect(result.current.scene.phase).toBe('failed');
  expect(result.current.locked).toBe(false);
  expect(failed.terminate).toHaveBeenCalledOnce();
  act(() => { result.current.start(); });
  failed.firstFrame();
  expect(result.current.scene.phase).toBe('starting');
  workers[1].firstFrame();
  expect(result.current.scene.phase).toBe('running');
});

test.each(['stop', 'cancel'])('a restart acknowledged just before %s cannot publish a stale count', async reason => {
  const { result } = open();
  act(() => { result.current.start(); });
  workers[0].firstFrame();
  const run = result.current.session!;
  const controller = new AbortController();
  const request = run.program('robots/infantry-1/programs/roboctrl/restart', controller.signal);
  const { seq } = workers[0].postMessage.mock.calls.at(-1)![0];
  workers[0].emit({ seq, result: {} });
  if (reason === 'stop') act(() => result.current.stop());
  else controller.abort(Error('cancelled'));
  await expect(request).rejects.toThrow(reason === 'stop' ? '仿真已停止' : 'cancelled');
  expect(run.scene.robots[0].programs[0].restart_count).toBe(0);
});

test('a paused run rejects drive commands while keeping its worker alive until stopped', async () => {
  const { result } = open();
  act(() => { result.current.start(); });
  workers[0].firstFrame();
  const run = result.current.session!;
  act(() => run.togglePause());
  expect(result.current.locked).toBe(true);
  expect(result.current.scene.physics_running).toBe(false);
  await expect(run.response('/api/v1/robots/infantry-1/remotes/operator', {
    method: 'POST', body: JSON.stringify({ action: 'drive' }),
  })).rejects.toThrow('已暂停');
  await expect(run.program('robots/infantry-1/programs/roboctrl/start')).rejects.toThrow('已暂停');
  expect(workers[0].postMessage).toHaveBeenLastCalledWith({ type: 'pause', paused: true });
  expect(workers[0].terminate).not.toHaveBeenCalled();
});

test('unmount during the debounce releases a preloaded worker without preparing a stale draft', async () => {
  const {unmount} = open();
  await act(() => vi.advanceTimersByTimeAsync(40));
  expect(workers).toHaveLength(1);
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(120));
  expect(workers[0].postMessage).not.toHaveBeenCalled();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(modules.close).toHaveBeenCalledOnce();
});

test('a page restored from the back-forward cache owns a new module set and stays stopped', async () => {
  const {result, unmount} = open();
  await act(() => vi.advanceTimersByTimeAsync(100));
  act(() => { result.current.start(); });
  workers[0].firstFrame();
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(modules.close).toHaveBeenCalledOnce();
  act(() => { result.current.start(); });
  expect(workers).toHaveLength(1);
  act(() => { window.dispatchEvent(new Event('pageshow')); });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(workers).toHaveLength(2);
  expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith({
    type:'prepare', document:expect.objectContaining({id:'practice'}),
  });
  expect(result.current.locked).toBe(false);
  unmount();
  expect(workers[1].terminate).toHaveBeenCalledOnce();
  expect(modules.close).toHaveBeenCalledTimes(2);
});

test('a change of project with the same scene id still retires the previous run', async () => {
  const {result, rerender} = open();
  act(() => { result.current.start(); });
  workers[0].firstFrame();
  const next = infantryScene();
  next.editor.workspace.id = 'different';
  rerender(next);
  expect(result.current.session).toBeUndefined();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(modules.close).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(workers[1].postMessage).toHaveBeenCalledOnce();
});

test('confirming a blocked route stops exactly the run shown in the dialog', async () => {
  const {result} = open();
  const prompt = () => result.current.navigation.blocked('/projects/one','/devices');
  act(() => {result.current.start();});
  const stale = prompt()!;
  expect(result.current.locked).toBe(true);
  act(() => {result.current.stop(); result.current.start();});
  await act(async () => {await expect(Effect.runPromise(stale.confirm)).rejects.toThrow('仿真已切换');});
  expect(result.current.locked).toBe(true);
  const active = result.current.session!;
  await act(async () => {await Effect.runPromise(prompt()!.confirm);});
  expect(active.closed).toBe(true);
  expect(prompt()).toBeUndefined();
  expect(result.current.locked).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(workers).toHaveLength(2);
});

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useBrowserSimulation } from '@/simulation/useBrowserSimulation';
import { infantryScene } from '../fixtures/simulation';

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
    ({ editor, catalog }) => useBrowserSimulation(editor, catalog, true),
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

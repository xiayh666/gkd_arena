import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import {TestClock} from 'effect/testing';
import {expect, test, vi} from 'vitest';
import {Notices, noticesLayer} from '@/core/notices';
import {StorageAccess} from '@/core/storage';
import {run} from '@/core/tasks';
import {DesktopHost, DesktopSession, desktopSession} from '@/desktop/session';
import type {Snapshot} from '@/desktop/desktop-webots';

const saved = {key:'demo', revision:'v1', document:{id:'test', robots:[]}};
const binding = {project:'arena', key:saved.key, revision:saved.revision, run:'first'};
const running: Snapshot = {
  protocol:'arena-desktop-v1', binding,
  scene:{id:'test', phase:'running', physics_running:true, competition_enabled:false, robots:[]},
};

function fixture() {
  let status:Snapshot = running;
  const events = new EventTarget();
  const storage = {getItem:vi.fn(() => null), setItem:vi.fn(), removeItem:vi.fn()};
  const send = vi.fn(async (url:string, _options:RequestInit) => {
    if (url.endsWith('/status')) return Response.json(status);
    if (url.endsWith('/catalog')) return Response.json({scene_id:'test', robots:[], device_models:[]});
    return Response.json({id:'op', state:'completed'});
  });
  const host = Layer.mergeAll(
    noticesLayer,
    Layer.succeed(StorageAccess, {device:() => storage, tab:() => storage}),
    Layer.succeed(DesktopHost, {send, focus:events, visibility:events, hidden:() => false}),
  );
  const service = desktopSession('arena').pipe(Layer.provideMerge(host));
  const execute = <A, E>(task:Effect.Effect<A, E, DesktopSession | Notices>) =>
    run(task.pipe(Effect.provide(service), Effect.provide(TestClock.layer())));
  const posts = () => send.mock.calls.filter(([, options]) => options.method === 'POST');
  return {send, execute, posts, storage, events, publish:(next:Snapshot) => { status = next; }};
}

test('the optional desktop remains dormant until opted in and revokes every attachment when its scope closes', async () => {
  const {execute, send, storage, events} = fixture();
  const retained = await execute(Effect.gen(function*() {
    const app = yield* DesktopSession;
    yield* app.select(saved);
    events.dispatchEvent(new Event('focus'));
    yield* TestClock.adjust(3600);
    expect(send).not.toHaveBeenCalled();
    yield* app.connect();
    expect(storage.setItem).toHaveBeenCalledWith('arena.desktop.connected.v1', 'yes');
    const first = yield* app.snapshot;
    expect(first.run).toBe('first');
    yield* app.select(undefined);
    expect((yield* app.snapshot).run).toBeUndefined();
    yield* app.select(saved);
    const second = yield* app.snapshot;
    expect(second.run).toBe('first');
    expect(second.control).not.toBe(first.control);
    expect((yield* Effect.flip(first.control('robots/a/arm-positions', {}))).message).toContain('切换');
    expect((yield* Effect.flip(app.checkRuntime(first.control))).message).toContain('切换');
    return second.control;
  }));
  const count = send.mock.calls.length;
  events.dispatchEvent(new Event('focus'));
  await expect(run(retained('robots/a/arm-positions', {}))).rejects.toThrow('切换');
  expect(send).toHaveBeenCalledTimes(count);
});

test('changed revision or a foreign project invalidates the previous program target before submit', async () => {
  const {execute, publish, posts} = fixture();
  await execute(Effect.gen(function*() {
    const app = yield* DesktopSession;
    yield* app.select(saved);
    yield* app.connect();
    const first = yield* app.snapshot;
    publish({...running, binding:{...binding, revision:'v2'}});
    yield* app.program(first.control, 'robots/a/programs/control/start', '启动');
    expect(yield* app.snapshot).toMatchObject({own:true, run:undefined});
    publish({...running, binding:{...binding, project:'other'}});
    yield* app.connect();
    expect(yield* app.snapshot).toMatchObject({own:false, run:undefined});
    yield* app.stop('first');
    yield* app.start(async () => saved);
  }));
  expect(posts()).toEqual([]);
});

test('a manual connection supersedes a stalled automatic read and stale status cannot revoke its result', async () => {
  const {execute, send, events} = fixture();
  await execute(Effect.gen(function*() {
    const app = yield* DesktopSession;
    yield* app.select(saved);
    yield* app.connect();
    const pending = Deferred.makeUnsafe<void>();
    let signal:AbortSignal | null | undefined;
    send.mockImplementationOnce((_url, options) => {
      signal = options.signal;
      Deferred.doneUnsafe(pending, Effect.void);
      return new Promise<Response>(() => {});
    });
    events.dispatchEvent(new Event('focus'));
    yield* Deferred.await(pending);
    events.dispatchEvent(new Event('visibilitychange'));
    expect(signal?.aborted).toBe(false);
    yield* app.connect();
    expect(signal?.aborted).toBe(true);
    expect(yield* app.snapshot).toMatchObject({available:true, probing:false, run:'first'});
  }));
});

test('double clicking start keeps one foreground command and does not resubmit an accepted operation', async () => {
  const {execute, send, posts, publish} = fixture();
  publish({...running, binding:null});
  const preparing = Deferred.makeUnsafe<void>();
  let finish!: () => void;
  const prepared = new Promise<void>(resolve => { finish = resolve; });
  const prepare = vi.fn(async () => {
    Deferred.doneUnsafe(preparing, Effect.void);
    await prepared;
    return saved;
  });
  await execute(Effect.gen(function*() {
    const app = yield* DesktopSession;
    yield* app.select(saved);
    const first = yield* Effect.forkChild(app.start(prepare));
    yield* Deferred.await(preparing);
    yield* app.start(prepare);
    expect(prepare).toHaveBeenCalledOnce();
    expect(posts()).toEqual([]);
    send.mockImplementationOnce(async () => {
      publish(running);
      return Response.json({id:'first', state:'completed'});
    });
    finish();
    yield* Fiber.join(first);
    expect(yield* app.snapshot).toMatchObject({pending:undefined, run:'first'});
    expect((yield* (yield* Notices).snapshot).map(message => message.message)).toContain('本机 Webots 已启动。');
  }));
  expect(posts()).toHaveLength(1);
  expect(posts()[0][0]).toMatch(/scene\/start$/);
});

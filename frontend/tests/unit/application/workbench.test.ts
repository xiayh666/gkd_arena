import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {afterEach, expect, test, vi} from 'vitest';
import {Workbench, WorkbenchHost, workbenchLayer, type Host} from '@/application/workbench';
import {WorkspaceTransport} from '@/core/http';
import {catalog, data, workspace} from '../../fixtures/workspace';

const disposers = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const dispose of disposers) await dispose();
  disposers.clear();
});

function open(host: Host, send: (path: string, init: RequestInit) => Promise<Response>) {
  const services = Layer.merge(Layer.succeed(WorkbenchHost, host), Layer.succeed(WorkspaceTransport, {send}));
  const runtime = ManagedRuntime.make(Layer.provide(workbenchLayer, services));
  disposers.add(runtime.dispose);
  return {
    snapshot: () => runtime.runPromise(Effect.flatMap(Workbench, app => app.snapshot)),
    refresh: () => runtime.runPromiseExit(Effect.flatMap(Workbench, app => app.refresh)),
    operate: (path = 'scene/start') => runtime.runPromise(Effect.flatMap(Workbench, app => app.operate(path, '启动'))),
    async close() { disposers.delete(runtime.dispose); await runtime.dispose(); },
  };
}

const answer = (path: string) => Response.json(path.endsWith('/project') ? workspace
  : path.endsWith('/catalog') ? catalog : path.endsWith('/status') ? data : {projects: [{id:workspace.id}]});

test('a hosted session recovers its complete directory on reconnect without local calls or command replay', async () => {
  let reconnect!: () => void, online = false;
  const notify = vi.fn(), unsubscribe = vi.fn();
  const paths: string[] = [];
  const session = open({mode:'hosted', notify, link: {
    snapshot: () => online ? 'connected' : 'failed',
    subscribe(listener) { reconnect = listener; return unsubscribe; },
  }}, async path => {
    paths.push(path);
    if (!online && path.endsWith('/catalog')) throw Error('link lost');
    return answer(path);
  });
  await vi.waitFor(async () => expect((await session.snapshot()).directoryError).toBe('link lost'));
  expect(notify).not.toHaveBeenCalled();
  online = true;
  reconnect();
  await vi.waitFor(async () => expect((await session.snapshot()).directory?.project.id).toBe(workspace.id));
  expect((await session.snapshot()).connection).toBe('online');
  expect(await session.operate()).toBe(false);
  expect(paths.every(path => /\/(catalog|project|directory)$/.test(path))).toBe(true);
  await session.close();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('supersession and disposal abort owned reads and never report a disconnection', async () => {
  const pending: AbortSignal[] = [];
  const notify = vi.fn();
  const session = open({mode:'local', hidden: () => true, notify}, async (path, init) => {
    if (!path.endsWith('/catalog')) return answer(path);
    pending.push(init.signal!);
    return new Promise<Response>(() => {});
  });
  await session.snapshot();
  expect(pending).toHaveLength(1);
  const refreshing = session.refresh();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].aborted).toBe(true);
  expect(pending[1].aborted).toBe(false);
  await session.close();
  expect(pending[1].aborted).toBe(true);
  const outcome = await refreshing;
  expect(outcome._tag === 'Failure' ? Cause.hasInterruptsOnly(outcome.cause) : outcome.value === undefined).toBe(true);
  expect(notify).not.toHaveBeenCalled();
});

test.each(['status', 'catalog'])('one disconnection is reported even when %s fails first', async first => {
  const notify = vi.fn();
  let online = true;
  const failures = new Map<string, () => void>();
  const session = open({mode:'local', hidden: () => true, notify}, async path => {
    if (online || !(path.endsWith('/status') || path.endsWith('/catalog'))) return answer(path);
    return new Promise<Response>((_, reject) => {
      failures.set(path.split('/').at(-1)!, () => reject(Error('offline')));
    });
  });
  await vi.waitFor(async () => {
    const before = await session.snapshot();
    expect(before.directory?.project).toEqual(workspace);
    expect(before.connection).toBe('online');
  });
  online = false;
  const request = session.refresh();
  await vi.waitFor(() => expect(failures.size).toBe(2));
  failures.get(first)!();
  await vi.waitFor(async () => {
    const current = await session.snapshot();
    if (first === 'status') expect(current.connection).toBe('offline');
    else expect(current.directoryError).toBe('offline');
  });
  failures.get(first === 'status' ? 'catalog' : 'status')!();
  expect(await request).toMatchObject({_tag:'Success', value:undefined});
  expect(notify).toHaveBeenCalledExactlyOnceWith('连接已中断，请检查运行服务。', 'warning');
  expect((await session.snapshot()).directory?.project).toEqual(workspace);
  expect(await session.operate()).toBe(false);
  online = true;
  expect(await session.refresh()).toMatchObject({_tag:'Success', value:workspace});
  await vi.waitFor(() => expect(notify).toHaveBeenLastCalledWith('运行服务已重新连接', 'success'));
  expect((await session.snapshot()).directoryError).toBeUndefined();
});

test('a directory error is reported when the local service is still online', async () => {
  const notify = vi.fn();
  let failed = false;
  const session = open({mode:'local', hidden:() => true, notify}, async path => {
    if (failed && path.endsWith('/catalog')) throw Error('invalid catalog');
    return answer(path);
  });
  await vi.waitFor(async () => expect((await session.snapshot()).directory).toBeDefined());
  failed = true;
  await session.refresh();
  expect(notify).toHaveBeenCalledExactlyOnceWith('内容目录加载失败：invalid catalog', 'error');
  expect((await session.snapshot()).connection).toBe('online');
});

test('a pending command excludes another submission and releases the slot after rejection', async () => {
  let finish!: (reply: Response) => void;
  const notify = vi.fn();
  let writes = 0;
  const session = open({mode:'local', hidden: () => true, notify}, async (path, init) => {
    if (init.method !== 'POST') return answer(path);
    writes++;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  await vi.waitFor(async () => expect((await session.snapshot()).connection).toBe('online'));
  const first = session.operate();
  await vi.waitFor(() => expect(writes).toBe(1));
  expect(await session.operate()).toBe(false);
  finish(Response.json({message:'busy'}, {status:409}));
  expect(await first).toBe(false);
  expect(writes).toBe(1);
  expect((await session.snapshot()).command).toBeUndefined();
  expect(notify).toHaveBeenCalledExactlyOnceWith('启动：busy', 'error');
});

test('a stop may supersede a pending scene start but never an unrelated command', async () => {
  const notify = vi.fn();
  const writes: AbortSignal[] = [];
  let finish!: () => void;
  const session = open({mode:'local', hidden: () => true, notify}, async (path, init) => {
    if (path.endsWith('/status')) return Response.json({
      capabilities: ['webots_physics'], scene: {...data.scene, phase: 'starting'},
    });
    if (init.method !== 'POST') return answer(path);
    writes.push(init.signal!);
    const response = Response.json({id:'job', state:'completed'});
    if (path.endsWith('/scene/stop')) return response;
    return new Promise<Response>(resolve => { finish = () => resolve(response); });
  });
  await vi.waitFor(async () => expect((await session.snapshot()).connection).toBe('online'));
  const program = session.operate('robots/robot-a/programs/control/start');
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(await session.operate('scene/stop')).toBe(false);
  expect(writes[0].aborted).toBe(false);
  finish();
  expect(await program).toBe(true);
  const start = session.operate();
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  expect(await session.operate('scene/stop')).toBe(true);
  expect(await start).toBe(false);
  expect(writes[1].aborted).toBe(true);
  expect(writes).toHaveLength(3);
  expect(notify).toHaveBeenCalledTimes(2);
});

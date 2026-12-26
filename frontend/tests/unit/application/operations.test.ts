import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {WorkspaceTransport, exchange} from '@/core/http';
import {directory, operation, runtimeStatus, waitForOperation} from '@/application/operations';
import {catalog, data, workspace} from '../../fixtures/workspace';
import {TaskSlot} from '@/core/TaskSlot';
import {fromPromise, run} from '@/core/tasks';

function execute<T>(task: Effect.Effect<T, Error, WorkspaceTransport>, send: (path: string, init: RequestInit) => Promise<Response>) {
  return run(Effect.provideService(task, WorkspaceTransport, {send}));
}

test('directory survives an unavailable optional listing and retains the active project', async () => {
  const result = await execute(directory, async path => {
    if (path.endsWith('directory')) throw Error('older host');
    return Response.json(path.endsWith('project') ? {...workspace, id: 'arena'} : {...catalog, robots: []});
  });
  expect(result.projects).toEqual([{id:'arena'}]);
  expect(result.catalog.robots).toEqual([]);
});

test('operation sends a single command and only polls the returned id', async () => {
  const states = ['queued', 'running', 'completed'];
  const requests: string[] = [];
  await execute(operation('scene/start', vi.fn(), 1), async (path, init) => {
    requests.push(init.method + ' ' + path);
    return Response.json({id:'a/b', state: states.shift()});
  });
  expect(requests).toEqual(['POST /api/v1/scene/start', 'GET /api/v1/operations/a%2Fb', 'GET /api/v1/operations/a%2Fb']);
});

test('an unknown receipt state fails at the boundary and is never polled or submitted again', async () => {
  const send = vi.fn(async () => Response.json({id:'job', state:'later'}));
  await expect(execute(operation('scene/start', vi.fn()), send)).rejects.toMatchObject({
    _tag: 'InvalidResponse', message: '操作回执无效',
  });
  expect(send).toHaveBeenCalledOnce();
});

test('a robot status cannot publish malformed isolation or scheduling data', async () => {
  const robot = data.scene.robots[0];
  for (const invalid of [
    {isolation: {can_buses: ['can0'], serial_ports: 42}},
    {programs: [{...robot.programs[0], scheduling: {degraded_reason: 42}}]},
  ]) {
    const response = {scene: {...data.scene, robots: [{...robot, ...invalid}]}};
    await expect(execute(runtimeStatus, async () => Response.json(response)))
      .rejects.toMatchObject({_tag: 'InvalidResponse', message: '运行状态响应无效'});
  }
});

test('a server error preserves status and message without resubmitting a write', async () => {
  const send = vi.fn(async () => Response.json({message:'revision conflict'}, {status:409}));
  const task = exchange('project/scenes/one', 'PUT', {body:{revision:'v1'}});
  expect(send).not.toHaveBeenCalled();
  await expect(execute(task, send)).rejects.toMatchObject({status:409, message:'revision conflict'});
  expect(send).toHaveBeenCalledOnce();
});

test('a no-content response completes a write and a non-JSON error retains its status', async () => {
  const remove = exchange('items/one', 'DELETE');
  await expect(execute(remove, async () => new Response(null, {status:204}))).resolves.toBeUndefined();
  await expect(execute(remove, async () => new Response('offline', {status:503})))
    .rejects.toMatchObject({status:503, message:'请求失败 (503)'});
});

test('only the original operation can complete a pending command', async () => {
  const read = vi.fn(() => Effect.succeed({id:'another', state:'completed'}));
  await expect(run(waitForOperation({id:'first',state:'running'}, read, 1))).rejects.toThrow('操作标识');
  expect(read).toHaveBeenCalledExactlyOnceWith('first');
});

test('a slot excludes synchronous re-entry before a command returns its first promise', async () => {
  const slot = new TaskSlot();
  const handler = {failure: vi.fn(), success: vi.fn()};
  const inner = vi.fn();
  await slot.start(Effect.sync(() => {
    void slot.start(Effect.sync(inner), handler);
    return 'submitted';
  }), handler);
  expect(inner).not.toHaveBeenCalled();
  expect(handler.success).toHaveBeenCalledExactlyOnceWith('submitted');
});

test('a slot suppresses repeat clicks and interrupts old reads without reporting stale results', async () => {
  const slot = new TaskSlot();
  const success = vi.fn(), failure = vi.fn(), settled = vi.fn();
  const handlers = {success, failure, settled};
  let signal!: AbortSignal;
  const first = slot.start(fromPromise(s => {
    signal = s;
    return new Promise<string>(() => {});
  }), handlers);
  await slot.start(Effect.succeed('duplicate'), handlers);
  expect(signal.aborted).toBe(false);
  await slot.start(Effect.succeed('latest'), handlers, 'latest');
  await first;
  expect(signal.aborted).toBe(true);
  expect(success).toHaveBeenCalledExactlyOnceWith('latest');
  expect(settled).toHaveBeenCalledOnce();
  expect(failure).not.toHaveBeenCalled();
  expect(slot.busy).toBe(false);
});

import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {afterEach, expect, onTestFinished, test, vi} from 'vitest';
import {exchange, WorkspaceTransport} from '@/core/http';
import {isSimulationPath} from '@/desktop/paths';
import {ResourceLink, connectionFor} from '@/downloads/connection';
import {ResourcePeer} from '@/downloads/peer';
import {openWorkspaceTransport} from '@/downloads/workspace';

vi.mock('@/downloads/peer', async original => ({
  ...await original<typeof import('@/downloads/peer')>(), hosted:true,
}));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function channel(state = 'open') {
  return {
    readyState:state, bufferedAmount:0, close:vi.fn(), send:vi.fn((_data: unknown) => {}),
    onopen:null as (() => void) | null, onclose:null as (() => void) | null,
    onmessage:null as ((event: {data:ArrayBuffer}) => void) | null,
  };
}
function response(id: number) {
  const data = new ArrayBuffer(7);
  const header = new DataView(data);
  header.setUint32(0, id);
  header.setUint16(4, 204);
  header.setUint8(6, 1);
  return {data};
}
async function open(dc = channel(), delay = 0) {
  const pc = {
    createDataChannel:vi.fn(() => dc), connectionState:'connected', close:vi.fn(),
  };
  const link = connectionFor(new ResourcePeer());
  const lost = vi.fn();
  const connect = vi.fn(() => pc as unknown as RTCPeerConnection);
  const connection = delay ? Effect.andThen(Effect.sleep(delay), Effect.sync(connect)) : Effect.sync(connect);
  const runtime = ManagedRuntime.make(Layer.provide(
    Layer.effect(WorkspaceTransport, openWorkspaceTransport),
    Layer.succeed(ResourceLink, {...link, connect:connection, lost}),
  ));
  onTestFinished(() => runtime.dispose());
  const {send} = await runtime.runPromise(WorkspaceTransport);
  return {pc, dc, connect, lost, send, runtime};
}

test('the hosted workspace rejects simulation commands before opening any transport', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const {send, connect, runtime} = await open();
  const path = '/api/v1/robots/heavy-1/remotes/rc';
  await expect(send(path,{method:'POST',body:JSON.stringify({action:'claim'})})).rejects.toThrow('没有绑定');
  for (const call of ['scene/start','scene/stop','projects/test/load','projects/test/scenes/a/load','operations/test','status']) {
    expect(isSimulationPath(call)).toBe(true);
    await expect(send('/api/v1/' + call)).rejects.toThrow();
  }
  await expect(runtime.runPromise(exchange('scene/start', 'POST'))).rejects.toThrow('没有绑定');
  await expect(runtime.runPromise(exchange('x'.repeat(4096)))).rejects.toThrow('格式无效');
  await expect(runtime.runPromise(exchange('project', 'PATCH', {body:'a'.repeat(2 * 1024 * 1024)})))
    .rejects.toThrow('2 MB');
  expect(connect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test('JSON exchange waits for both negotiation and channel opening before timing the response', async () => {
  vi.useFakeTimers();
  const {pc, dc, runtime} = await open(channel('connecting'), 13_800);
  const pending = runtime.runPromise(exchange('project'));
  await vi.advanceTimersByTimeAsync(14_000);
  expect(pc.createDataChannel).toHaveBeenCalledOnce();
  expect(dc.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10_000);
  dc.readyState = 'open';
  dc.onopen!();
  await vi.advanceTimersByTimeAsync(9_500);
  expect(dc.send).toHaveBeenCalledOnce();
  dc.onmessage!(response(1));
  await expect(pending).resolves.toBeUndefined();
});

test('the default direct send timeout is allocated only after channel preparation', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const {send, dc} = await open(channel('connecting'));
  const pending = send('/api/v1/project');
  await vi.waitFor(() => expect(dc.onopen).toBeTypeOf('function'));
  expect(timeout).not.toHaveBeenCalledWith(20_000);
  dc.readyState = 'open';
  dc.onopen!();
  await vi.waitFor(() => expect(dc.send).toHaveBeenCalledOnce());
  expect(timeout).toHaveBeenCalledWith(20_000);
  dc.onmessage!(response(1));
  expect((await pending).status).toBe(204);
});

test('canceling a write during preparation never submits it or closes a shared channel', async () => {
  const {dc, pc, runtime} = await open(channel('connecting'));
  const controller = new AbortController();
  const write = runtime.runPromiseExit(exchange('project', 'PATCH', {body:{}}), {signal:controller.signal});
  const read = runtime.runPromise(exchange('project'));
  await vi.waitFor(() => expect(dc.onopen).toBeTypeOf('function'));
  controller.abort();
  expect((await write)._tag).toBe('Failure');
  dc.readyState = 'open';
  dc.onopen!();
  await vi.waitFor(() => expect(dc.send).toHaveBeenCalledOnce());
  expect(dc.send.mock.calls[0][0]).toContain('"method":"GET"');
  expect(pc.createDataChannel).toHaveBeenCalledOnce();
  dc.onmessage!(response(1));
  await expect(read).resolves.toBeUndefined();
});

test('a submitted write times out once and emits only the cancel frame after its body', async () => {
  vi.useFakeTimers();
  const {dc, runtime, connect} = await open();
  const failed = expect(runtime.runPromise(exchange('project', 'PATCH', {body:{}})))
    .rejects.toMatchObject({_tag:'TransportError', kind:'timeout'});
  await vi.advanceTimersByTimeAsync(10_100);
  await failed;
  expect(connect).toHaveBeenCalledOnce();
  expect(dc.send).toHaveBeenCalledTimes(3);
  expect(dc.send).toHaveBeenLastCalledWith(JSON.stringify({cancel:1}));
});

test('a GET can switch peers only once across preparation and submission', async () => {
  const {dc, pc, connect, runtime} = await open(channel('connecting'));
  const second = channel();
  connect.mockReturnValueOnce(pc as unknown as RTCPeerConnection).mockReturnValueOnce({
    createDataChannel: () => second, connectionState:'closed',
  } as unknown as RTCPeerConnection);
  const pending = runtime.runPromise(exchange('project'));
  await vi.waitFor(() => expect(dc.onclose).toBeTypeOf('function'));
  pc.connectionState = 'closed';
  dc.onclose!();
  await vi.waitFor(() => expect(second.send).toHaveBeenCalledOnce());
  second.onclose!();
  await expect(pending).rejects.toThrow('无法连接');
  expect(connect).toHaveBeenCalledTimes(2);
  expect(dc.send).not.toHaveBeenCalled();
  expect(second.send).toHaveBeenCalledOnce();
});

test('canceling one read never closes or supplies the next receiver on a shared channel', async () => {
  const {pc, dc, send, lost} = await open();
  const controller = new AbortController();
  const first = send('/api/v1/project', {signal:controller.signal});
  const second = send('/api/v1/device-models');
  await vi.waitFor(() => expect(dc.send).toHaveBeenCalledTimes(2));
  controller.abort();
  await expect(first).rejects.toMatchObject({name:'AbortError'});
  expect(dc.send).toHaveBeenLastCalledWith(JSON.stringify({cancel:1}));
  dc.onmessage!(response(1));
  dc.onmessage!(response(2));
  expect((await second).status).toBe(204);
  expect(pc.createDataChannel).toHaveBeenCalledOnce();
  expect(dc.close).not.toHaveBeenCalled();
  expect(lost).not.toHaveBeenCalled();
});

test.each(['open','connecting'])('leaving the workspace retires a %s channel without disturbing the account link', async state => {
  const {pc, dc, send, lost, runtime, connect} = await open(channel(state));
  const pending = send('/api/v1/project', {method:'PATCH', body:'{}'});
  const stopped = expect(pending).rejects.toMatchObject({name:'AbortError'});
  await vi.waitFor(() => expect(pc.createDataChannel).toHaveBeenCalledOnce());
  if (state === 'open') await vi.waitFor(() => expect(dc.send).toHaveBeenCalled());
  dc.send.mockClear().mockImplementation(() => { throw Error('retired'); });
  await runtime.dispose();
  await stopped;
  expect(dc.close).toHaveBeenCalledOnce();
  expect(dc.onopen).toBeNull();
  expect(dc.onmessage).toBeNull();
  expect(dc.onclose).toBeNull();
  expect(pc.close).not.toHaveBeenCalled();
  expect(dc.send).not.toHaveBeenCalled();
  expect(lost).not.toHaveBeenCalled();
  await expect(send('/api/v1/project')).rejects.toMatchObject({name:'AbortError'});
  expect(connect).toHaveBeenCalledOnce();
});

test('losing a submitted write does not reconnect or replay it', async () => {
  const {send, connect, dc, lost} = await open();
  const pending = send('/api/v1/project', {method:'PATCH', body:'{}'});
  await vi.waitFor(() => expect(dc.send).toHaveBeenCalledTimes(2));
  dc.onclose!();
  await expect(pending).rejects.toThrow('无法连接');
  expect(connect).toHaveBeenCalledOnce();
  expect(lost).toHaveBeenCalledOnce();
  expect(dc.send).toHaveBeenCalledTimes(2);
});

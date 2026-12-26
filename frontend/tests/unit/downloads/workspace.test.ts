import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {afterEach, expect, onTestFinished, test, vi} from 'vitest';
import {WorkspaceTransport} from '@/core/http';
import {isSimulationPath} from '@/desktop/paths';
import {ResourceLink, connectionFor} from '@/downloads/connection';
import {ResourcePeer} from '@/downloads/peer';
import {openWorkspaceTransport} from '@/downloads/workspace';

vi.mock('@/downloads/peer', async original => ({
  ...await original<typeof import('@/downloads/peer')>(), hosted:true,
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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
async function open(dc = channel()) {
  const pc = {
    createDataChannel:vi.fn(() => dc), connectionState:'connected', close:vi.fn(),
  };
  const link = connectionFor(new ResourcePeer());
  const lost = vi.fn();
  const connect = vi.fn(() => pc as unknown as RTCPeerConnection);
  const runtime = ManagedRuntime.make(Layer.provide(
    Layer.effect(WorkspaceTransport, openWorkspaceTransport),
    Layer.succeed(ResourceLink, {...link, connect:Effect.sync(connect), lost}),
  ));
  onTestFinished(() => runtime.dispose());
  const {send} = await runtime.runPromise(WorkspaceTransport);
  return {pc, dc, connect, lost, send, runtime};
}

test('the hosted workspace rejects simulation commands before opening any transport', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const {send, connect} = await open();
  const path = '/api/v1/robots/heavy-1/remotes/rc';
  await expect(send(path,{method:'POST',body:JSON.stringify({action:'claim'})})).rejects.toThrow('没有绑定');
  for (const call of ['scene/start','scene/stop','projects/test/load','projects/test/scenes/a/load','operations/test','status']) {
    expect(isSimulationPath(call)).toBe(true);
    await expect(send('/api/v1/' + call)).rejects.toThrow();
  }
  expect(connect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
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

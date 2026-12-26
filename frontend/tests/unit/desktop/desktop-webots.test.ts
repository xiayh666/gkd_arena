import {afterEach, expect, test, vi} from 'vitest';
import {bindDesktop, desktopControl, desktopStatus, DesktopOffline, isSimulationPath, startDesktop, stopDesktop} from '@/desktop/desktop-webots';
import type {SceneDocument} from '@/api';
import {workspaceResponse} from '@/downloads/workspace';
import {peer} from '@/downloads/peer';

vi.mock('@/downloads/peer', () => ({
  hosted:true, peer:{connect:vi.fn()}, ConnectionLost:Error, opened:vi.fn(), abortable:vi.fn(),
}));
afterEach(() => {vi.unstubAllGlobals();vi.clearAllMocks();bindDesktop();});
const doc: SceneDocument = {key:'ordinary',revision:'v2',document:{id:'test',robots:[]}};
const request = () => vi.fn(async (_url:string, _options:RequestInit) => Response.json({id:'test-run',state:'queued'}));

test('launches a saved scene on loopback and stops only the chosen local run', async () => {
  const send = request();
  vi.stubGlobal('fetch', send);
  const start = await startDesktop('heavy',doc);
  await stopDesktop(start.id);
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    'http://127.0.0.1:17906/api/v1/scene/start','http://127.0.0.1:17906/api/v1/scene/stop',
  ]);
  const options=send.mock.calls[0][1];
  expect(options).toMatchObject({method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
  expect(JSON.parse(options.body as string)).toEqual({project:'heavy',...doc});
  expect(new Headers(options.headers).has('X-Arena-Run')).toBe(false);
  expect(new Headers(send.mock.calls[1][1].headers).get('X-Arena-Run')).toBe(start.id);
});

test('hosted workspace never sends simulation commands to a desktop or appliance', async () => {
  const send=request();
  vi.stubGlobal('fetch',send);
  const path='/api/v1/robots/heavy-1/remotes/rc';
  await expect(workspaceResponse(path,{method:'POST'})).rejects.toThrow('没有绑定');
  const unbind = bindDesktop('current');
  await expect(workspaceResponse(path,{method:'POST',body:JSON.stringify({action:'claim'})})).rejects.toThrow('没有绑定');
  unbind();
  await expect(workspaceResponse(path,{method:'POST'})).rejects.toThrow('没有绑定');
  for (const call of ['scene/start','scene/stop','projects/test/load','projects/test/scenes/a/load','operations/test','status']) {
    expect(isSimulationPath(call)).toBe(true);
    await expect(workspaceResponse('/api/v1/'+call)).rejects.toThrow();
  }
  expect(peer.connect).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('a lost local service never causes a command retry or a cloud launch', async () => {
  const send=request().mockRejectedValue(new TypeError('network'));
  vi.stubGlobal('fetch',send);
  await expect(startDesktop('heavy',doc)).rejects.toBeInstanceOf(DesktopOffline);
  expect(send).toHaveBeenCalledTimes(1);
  bindDesktop('current');
  await expect(desktopControl('robots/heavy-1/can/1-2-3/0',{})).rejects.toBeInstanceOf(DesktopOffline);
  expect(send).toHaveBeenCalledTimes(2);
  expect(peer.connect).not.toHaveBeenCalled();
});

test('checks companion protocol, drops replies from the previous run and rejects non-control paths',async()=>{
  const send=request();
  vi.stubGlobal('fetch',send);
  await expect(desktopStatus()).rejects.toBeInstanceOf(DesktopOffline);
  bindDesktop('first');
  const pending = desktopControl('robots/a/arm-positions',{});
  bindDesktop('second');
  await expect(pending).rejects.toThrow('切换');
  await expect(desktopControl('project',{})).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
});

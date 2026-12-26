import {afterEach, expect, test, vi} from 'vitest';
import {desktopClient, DesktopOffline} from '@/desktop/desktop-webots';
import {run} from '@/core/tasks';
import type {SceneDocument} from '@/api';
import {ResourcePeer} from '@/downloads/peer';

afterEach(() => {vi.restoreAllMocks();});
const doc: SceneDocument = {key:'ordinary',revision:'v2',document:{id:'test',robots:[]}};
const request = () => vi.fn(async (_url:string, _options:RequestInit) => Response.json({id:'test-run',state:'queued'}));

test('launches a saved scene on loopback and stops only the chosen local run', async () => {
  const send = request();
  const client = desktopClient(send);
  const start = await run(client.start('heavy',doc));
  await run(client.stop(start.id));
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    'http://127.0.0.1:17906/api/v1/scene/start','http://127.0.0.1:17906/api/v1/scene/stop',
  ]);
  const options=send.mock.calls[0][1];
  expect(options).toMatchObject({method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
  expect(JSON.parse(options.body as string)).toEqual({project:'heavy',...doc});
  expect(new Headers(options.headers).has('X-Arena-Run')).toBe(false);
  expect(new Headers(send.mock.calls[1][1].headers).get('X-Arena-Run')).toBe(start.id);
});

test('a lost local service never causes a command retry or a cloud launch', async () => {
  const connect = vi.spyOn(ResourcePeer.prototype, 'connect');
  const send=request().mockRejectedValue(new TypeError('network'));
  const client = desktopClient(send);
  await expect(run(client.start('heavy',doc))).rejects.toBeInstanceOf(DesktopOffline);
  expect(send).toHaveBeenCalledTimes(1);
  const connection = client.attach('current');
  await expect(run(connection.request('robots/heavy-1/can/1-2-3/0',{}))).rejects.toBeInstanceOf(DesktopOffline);
  expect(send).toHaveBeenCalledTimes(2);
  expect(connect).not.toHaveBeenCalled();
});

test('checks companion protocol, drops replies from the previous run and rejects non-control paths',async()=>{
  const send=request();
  const client = desktopClient(send);
  await expect(run(client.status)).rejects.toBeInstanceOf(DesktopOffline);
  const first = client.attach('first');
  const pending = run(first.request('robots/a/arm-positions',{}));
  first.close();
  const second = client.attach('first');
  await expect(pending).rejects.toThrow('切换');
  await expect(run(first.request('robots/a/arm-positions',{}))).rejects.toThrow('切换');
  await expect(run(second.request('project',{}))).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
});

import {afterEach, expect, test, vi} from 'vitest';
import {install, watchInstallation} from '@/downloads/installer';
import {run} from '@/core/tasks';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function local() {
  const send = vi.fn();
  vi.stubGlobal('location', {hostname: '127.0.0.1'});
  vi.stubGlobal('fetch', send);
  return send;
}

test('host installation is unavailable on remote origins even for a direct command', async () => {
  const send = local();
  vi.stubGlobal('location', {hostname:'arena.invalid'});
  await expect(run(install(['world']))).rejects.toThrow('仅支持在本机');
  expect(send).not.toHaveBeenCalled();
});

test('an ambiguous enqueue response never retries the host write', async () => {
  const send = local().mockResolvedValue(Response.json({queued: false}));
  await expect(run(install(['world']))).rejects.toMatchObject({_tag:'InvalidResponse'});
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith('/api/v1/resources',expect.objectContaining({
    method:'POST', body:'["world"]', headers:expect.objectContaining({'X-Arena-Action':'install'}),
  }));
});

test('read through the final status, stop polling when idle and reject invalid progress', async () => {
  vi.useFakeTimers();
  const row = {id:'world', name:'场地', category:'场地', version:'1', requires:[], total:100, error:null};
  const reply = (state: string, done: number) => Response.json({configured:true, packages:[{...row, state, done}]});
  const send = local().mockResolvedValueOnce(reply('queued', 0)).mockResolvedValueOnce(reply('installed', 100))
    .mockResolvedValueOnce(reply('downloading', 101));
  const states: string[] = [];
  const load = watchInstallation(value => states.push(value.packages[0].state));
  const ready = run(load);
  await vi.advanceTimersByTimeAsync(2000);
  await ready;
  expect(send).toHaveBeenCalledTimes(2);
  await expect(run(load)).rejects.toMatchObject({_tag:'InvalidResponse'});
  expect(states).toEqual(['queued', 'installed']);
});

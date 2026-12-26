import {afterEach, expect, test, vi} from 'vitest';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {HostInstaller, InstallationTransport, installerLayer, install, watchInstallation} from '@/downloads/installer';
import {fromPromise, run} from '@/core/tasks';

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

test('refresh can replace a read while an unconfirmed host write remains exclusive', async () => {
  let answer!: (reply: unknown) => void;
  let writes = 0;
  const reads: AbortSignal[] = [];
  const request = (options: RequestInit) => fromPromise<unknown>(signal => {
    if (options.method === 'POST') {
      writes++;
      return new Promise<unknown>(resolve => { answer = resolve; });
    }
    reads.push(signal);
    if (reads.length === 1) return Promise.resolve({configured:true, packages:[]});
    return new Promise<never>(() => {});
  });
  const runtime = ManagedRuntime.make(Layer.provide(installerLayer, Layer.succeed(InstallationTransport, {request})));
  try {
    const owner = await runtime.runPromise(HostInstaller);
    await vi.waitFor(async () => expect((await runtime.runPromise(owner.snapshot)).catalog).toBeDefined());
    await runtime.runPromise(owner.install(['world']));
    await runtime.runPromise(owner.refresh);
    await runtime.runPromise(owner.refresh);
    expect(reads[1].aborted).toBe(true);
    await runtime.runPromise(owner.install(['world']));
    expect(writes).toBe(1);
    answer({queued:false});
    await vi.waitFor(async () => expect((await runtime.runPromise(owner.snapshot)).error).toContain('未确认'));
    expect(writes).toBe(1);
  } finally {
    await runtime.dispose();
  }
  expect(reads[2].aborted).toBe(true);
});

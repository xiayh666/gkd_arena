import * as Effect from 'effect/Effect';
import * as Cause from 'effect/Cause';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {expect, onTestFinished, test, vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {BrowserIndex, indexLayer} from '@/downloads/browserIndex';
import {connectionFor, ResourceLink} from '@/downloads/connection';
import {ResourcePeer} from '@/downloads/peer';

const bytes = (s: string) => new TextEncoder().encode(s);
const hash = (s: string) => bytesToHex(sha256(bytes(s)));
const catalog = [{
  id:'demo', name:'Demo', category:'机器人', version:'1', files:[{url:'/assets/robot.glb', sha256:hash('abc'), size:3}],
}];
const raw = JSON.stringify(catalog);
const digest = hash(raw);

async function setup(cache = new Map<string, string>()) {
  const client = new ResourcePeer();
  const load = vi.spyOn(client, 'buffer').mockResolvedValue(bytes(raw).buffer);
  const runtime = ManagedRuntime.make(Layer.provide(indexLayer({
    getItem:key => cache.get(key) ?? null,
    setItem:(key, value) => { cache.set(key, value); },
  }), Layer.succeed(ResourceLink, connectionFor(client))));
  onTestFinished(() => runtime.dispose());
  const index = await runtime.runPromise(BrowserIndex);
  return {index, runtime, load};
}

test('a cached browser manifest is scoped to the account and validated before use', async () => {
  const cache = new Map<string, string>([
    ['arena-model-index-v1.112', raw],
    ['arena-model-index-v1.113', 'broken'],
  ]);
  const {index, runtime, load} = await setup(cache);
  await expect(runtime.runPromise(index.read(112, digest))).resolves.toEqual(catalog);
  expect(load).not.toHaveBeenCalled();
  const left = runtime.runPromise(index.read(113, digest));
  const right = runtime.runPromise(index.read(113, digest));
  expect(await left).toBe(await right);
  expect(load).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledWith('/browser-index', {hash:digest, limit:2 * 1024 * 1024, signal:expect.any(AbortSignal)});
  expect(cache.get('arena-model-index-v1.113')).toBe(raw);
});

test('losing a view keeps the shared hint alive while explicit retry abandons it and starts a new read', async () => {
  const {index, runtime, load} = await setup();
  let signal!: AbortSignal;
  load.mockImplementationOnce((_path, options) => {
    signal = options!.signal!;
    return new Promise<never>(() => {});
  });
  const controller = new AbortController();
  const view = runtime.runPromiseExit(index.read(114, digest), {signal:controller.signal});
  const warming = runtime.runPromiseExit(index.read(114, digest));
  controller.abort();
  const left = await view;
  expect(left._tag === 'Failure' && Cause.hasInterruptsOnly(left.cause)).toBe(true);
  expect(signal.aborted).toBe(false);
  index.cancel();
  const canceled = await warming;
  expect(canceled._tag === 'Failure' && Cause.hasInterruptsOnly(canceled.cause)).toBe(true);
  expect(signal.aborted).toBe(true);
  await expect(runtime.runPromise(index.read(114, digest))).resolves.toEqual(catalog);
  expect(load).toHaveBeenCalledTimes(2);
});

test('each preview must be small and match the declared device name', async () => {
  const {index, runtime, load} = await setup();
  const file = {url:'/device-previews/motor.glb', size:28, sha256:hash('example')};
  for (const preview of [file, {...file, size:524289}, {...file, url:'/assets/devices/motor.glb'},
    {...file, url:'/device-previews/other.glb'}, {...file, sha256:'invalid'}]) {
    const entry = JSON.stringify([{
      id:'devices', name:'Device', category:'设备', version:'1', files:[{...file, url:'/assets/devices/motor.glb', preview}],
    }]);
    load.mockResolvedValue(bytes(entry).buffer);
    const result = runtime.runPromise(index.read(650, hash(entry)));
    if (preview === file) await expect(result).resolves.toHaveLength(1);
    else await expect(result).rejects.toThrow('网页资源清单无效');
  }
});

test('disposing the account drops a completed manifest even when the service is retained', async () => {
  const {index, runtime, load} = await setup();
  await expect(runtime.runPromise(index.read(114, digest))).resolves.toEqual(catalog);
  await runtime.dispose();
  const exit = await Effect.runPromiseExit(index.read(114, digest));
  expect(exit._tag === 'Failure' && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  expect(load).toHaveBeenCalledOnce();
});

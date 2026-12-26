import * as Cause from 'effect/Cause';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {afterEach, beforeEach, expect, onTestFinished, test, vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {ResourceLink, connectionFor} from '@/downloads/connection';
import {previewTask} from '@/downloads/devicePreview';
import {DownloadService, downloadLayer, type Asset} from '@/downloads/library';
import {ResourcePeer} from '@/downloads/peer';
import type {FileStore} from '@/downloads/storage';

vi.mock('@/downloads/peer', async (load) => ({...await load<typeof import('@/downloads/peer')>(), hosted:true}));

const data = new TextEncoder().encode('test model with a known digest');
const file = {url:'/device-previews/motor.glb', size:data.byteLength, sha256:bytesToHex(sha256(data))};
const asset = {...file, url:'/assets/devices/motor.glb', sha256:'1'.repeat(64)};

function store(): FileStore {
  const files = new Map<string, Blob>();
  return {
    get: async hash => files.get(hash),
    put: async (hash, blob) => { files.set(hash, blob); },
    keys: async () => [...files.keys()],
    remove: async keys => { keys.forEach(key => files.delete(key)); },
  };
}
async function previewLibrary(client: ResourcePeer, model: Asset) {
  const cache = store();
  const runtime = ManagedRuntime.make(Layer.provideMerge(
    downloadLayer([{id:'devices', name:'Device', category:'设备', version:'1', files:[model]}], {
      files:name => name === 'arena-card-models-7' ? cache : store(), watch:() => undefined,
    }),
    Layer.succeed(ResourceLink, connectionFor(client)),
  ));
  onTestFinished(() => runtime.dispose());
  const library = await runtime.runPromise(DownloadService);
  await runtime.runPromise(library.initialize(false, 7));
  return {runtime, cache};
}

beforeEach(() => vi.stubGlobal('window', {location:new URL('https://arena.example/devices')}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('cards share an in-flight verified preview and reuse the per-user cache', async () => {
  const client = new ResourcePeer();
  const load = vi.spyOn(client, 'buffer').mockResolvedValue(data.buffer);
  const {runtime, cache} = await previewLibrary(client, {...asset, preview:file});
  const first = new AbortController();
  const a = runtime.runPromiseExit(previewTask(asset.url), {signal:first.signal});
  const b = runtime.runPromise(previewTask(asset.url));
  first.abort();
  const exit = await a;
  expect(exit._tag === 'Failure' && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  await expect(b).resolves.toEqual(data.buffer);
  await expect(runtime.runPromise(previewTask(asset.url))).resolves.toEqual(data.buffer);
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith(file.url, {expected:file.size, hash:file.sha256, signal:expect.any(AbortSignal)});
  await cache.put(file.sha256, new Blob([new Uint8Array(file.size)]));
  await expect(runtime.runPromise(previewTask(asset.url))).resolves.toEqual(data.buffer);
  expect(load).toHaveBeenCalledTimes(2);
});

test('a missing or failed preview never requests the full model or falls back to HTTP', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const client = new ResourcePeer();
  const load = vi.spyOn(client, 'buffer').mockRejectedValue(Error('offline'));
  const missing = await previewLibrary(client, asset);
  await expect(missing.runtime.runPromise(previewTask(asset.url))).resolves.toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  const broken = await previewLibrary(client, {...asset, preview:file});
  await expect(broken.runtime.runPromise(previewTask(asset.url))).rejects.toThrow('offline');
  expect(load).toHaveBeenCalledTimes(1);
  expect(load.mock.calls[0][0]).toBe(file.url);
  expect(fetch).not.toHaveBeenCalled();
});

test('a shared card request releases the transport when its last view leaves', async () => {
  const client = new ResourcePeer();
  let signal!: AbortSignal;
  const load = vi.spyOn(client, 'buffer').mockImplementation((_url, options) => {
    signal = options!.signal!;
    return new Promise<ArrayBuffer>(() => {});
  });
  const {runtime} = await previewLibrary(client, {...asset, preview:file});
  const first = new AbortController(), second = new AbortController();
  const a = runtime.runPromiseExit(previewTask(asset.url), {signal:first.signal});
  const b = runtime.runPromiseExit(previewTask(asset.url), {signal:second.signal});
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  first.abort();
  await a;
  expect(signal.aborted).toBe(false);
  second.abort();
  await b;
  expect(signal.aborted).toBe(true);
  load.mockResolvedValueOnce(data.buffer);
  await expect(runtime.runPromise(previewTask(asset.url))).resolves.toEqual(data.buffer);
  expect(load).toHaveBeenCalledTimes(2);
});

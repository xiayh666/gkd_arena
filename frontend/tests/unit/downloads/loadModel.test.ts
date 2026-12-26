import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {BufferGeometry, Mesh, MeshBasicMaterial, Texture} from 'three';
import {GLTFLoader, type GLTF} from 'three/addons/loaders/GLTFLoader.js';
import {afterEach, expect, onTestFinished, test, vi} from 'vitest';
import {resourceLayer} from '@/downloads/connection';
import {DownloadService, downloadLayer, type DownloadStorage} from '@/downloads/library';
import {ModelAssets, modelAssetsLayer, sceneModel} from '@/downloads/loadModel';

const url = '/assets/robots/motor.glb';
const document = (name: string) => JSON.stringify({
  asset:{version:'2.0'}, scene:0, scenes:[{name, nodes:[0]}], nodes:[{name:'shaft'}],
});

async function workspace(storage?: DownloadStorage) {
  const runtime = ManagedRuntime.make(Layer.provideMerge(
    modelAssetsLayer, Layer.provideMerge(downloadLayer([], storage), resourceLayer),
  ));
  onTestFinished(() => runtime.dispose());
  const source = await runtime.runPromise(ModelAssets);
  return {runtime, source};
}

async function model() {
  const result = await new GLTFLoader().parseAsync(document('motor'), '');
  const geometry = new BufferGeometry(), map = new Texture();
  const material = new MeshBasicMaterial({map});
  const released = [vi.spyOn(geometry, 'dispose'), vi.spyOn(material, 'dispose'), vi.spyOn(map, 'dispose')];
  result.scene.add(new Mesh(geometry, material), new Mesh(geometry, [material, material]));
  return {result, released};
}

async function interrupted<A, E>(pending: Promise<import('effect/Exit').Exit<A, E>>) {
  const exit = await pending;
  expect(exit._tag === 'Failure' && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('concurrent views share one decoded model, but independent workspaces own separate resources', async () => {
  const left = await workspace(), right = await workspace();
  const first = await model(), second = await model();
  const parse = vi.spyOn(GLTFLoader.prototype, 'parseAsync')
    .mockResolvedValueOnce(first.result).mockResolvedValueOnce(second.result);
  const fetch = vi.fn(async () => new Response(document('motor')));
  vi.stubGlobal('fetch', fetch);
  const cdn = 'https://cdn.example/models/motor.glb';
  const [a, b] = await Promise.all([
    left.runtime.runPromise(sceneModel(cdn)), left.runtime.runPromise(sceneModel(cdn)),
  ]);
  expect(a).toBe(b);
  expect(await left.runtime.runPromise(sceneModel(cdn))).toBe(a);
  expect(parse).toHaveBeenCalledExactlyOnceWith(expect.any(ArrayBuffer), 'https://cdn.example/models/');
  expect(await right.runtime.runPromise(sceneModel(cdn))).toBe(second.result.scene);
  expect(fetch).toHaveBeenCalledTimes(2);
  await left.runtime.dispose();
  for (const dispose of first.released) expect(dispose).toHaveBeenCalledOnce();
  for (const dispose of second.released) expect(dispose).not.toHaveBeenCalled();
  await interrupted(Effect.runPromiseExit(left.source.scene(cdn)));
  expect(await right.runtime.runPromise(sceneModel(cdn))).toBe(second.result.scene);
  expect(fetch).toHaveBeenCalledTimes(2);
  await right.runtime.dispose();
  for (const dispose of second.released) expect(dispose).toHaveBeenCalledOnce();
});

test('the last departing view aborts the file transfer and a later view can retry the same source', async () => {
  const {source} = await workspace();
  const fetch = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(() => {}));
  vi.stubGlobal('fetch', fetch);
  const a = new AbortController(), b = new AbortController();
  const first = Effect.runPromiseExit(source.scene(url), {signal:a.signal});
  const second = Effect.runPromiseExit(source.scene(url), {signal:b.signal});
  expect(fetch).toHaveBeenCalledOnce();
  const signal = fetch.mock.calls[0][1].signal!;
  a.abort();
  await interrupted(first);
  expect(signal.aborted).toBe(false);
  b.abort();
  await interrupted(second);
  expect(signal.aborted).toBe(true);
  fetch.mockResolvedValueOnce(new Response(document('retry')));
  expect((await Effect.runPromise(source.scene(url))).name).toBe('retry');
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('closing the workspace interrupts pending world data and discards a late decoder result', async () => {
  const {runtime, source} = await workspace();
  const {result, released} = await model();
  let finish!: (result: GLTF) => void;
  const decoding = new Promise<GLTF>(resolve => { finish = resolve; });
  const parse = vi.spyOn(GLTFLoader.prototype, 'parseAsync').mockReturnValueOnce(decoding);
  const fetch = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(() => {}))
    .mockResolvedValueOnce(new Response(document('late')));
  vi.stubGlobal('fetch', fetch);
  // The references outlive the runtime on purpose, as a late SDK callback can.
  const scene = Effect.runPromiseExit(source.scene(url));
  await vi.waitFor(() => expect(parse).toHaveBeenCalledOnce());
  const world = Effect.runPromiseExit(source.world('/world.stl'));
  const signal = fetch.mock.calls[1][1].signal!;
  await runtime.dispose();
  await interrupted(world);
  await interrupted(scene);
  expect(signal.aborted).toBe(true);
  finish(result);
  await decoding;
  for (const dispose of released) expect(dispose).toHaveBeenCalledOnce();
  await interrupted(Effect.runPromiseExit(source.outlines(url)));
  await interrupted(Effect.runPromiseExit(source.world('/world.stl')));
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('a manifest revision at the same URL uses the new installed bytes without a network fallback', async () => {
  vi.stubGlobal('window', {location:new URL('https://arena.example/')});
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const files = new Map<string, Blob>();
  const {runtime} = await workspace({
    files:() => ({
      keys:async () => [...files.keys()], get:async hash => files.get(hash),
      put:vi.fn(), remove:vi.fn(),
    }),
    watch:() => undefined,
  });
  const library = await runtime.runPromise(DownloadService);
  function update(name: string) {
    const blob = new Blob([document(name)]);
    files.set(name, blob);
    library.accept(7, name, [{
      id:'device', name, version:name, category:'设备', files:[{url, size:blob.size, sha256:name}],
    }]);
  }
  update('before');
  await runtime.runPromise(library.initialize(false, 7));
  expect((await runtime.runPromise(sceneModel(url))).name).toBe('before');
  update('after');
  expect((await runtime.runPromise(sceneModel(url))).name).toBe('after');
  update('missing');
  files.delete('missing');
  await expect(runtime.runPromise(sceneModel(url))).rejects.toThrow('本机缺少');
  expect(fetch).not.toHaveBeenCalled();
});

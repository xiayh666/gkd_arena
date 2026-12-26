import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Scope from 'effect/Scope';
import {type Group, InstancedMesh, Line, LoaderUtils, Mesh, Points, SkinnedMesh, Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {SharedReads} from '../core/files';
import {asError, fromPromise} from '../core/tasks';
import {ResourceLink} from './connection';
import {DownloadService, readBinary} from './library';
import {requestResource} from './resources';

type Edges = {
  data: ArrayBuffer;
  manifest: Record<string, {offset: number; count: number}>;
};

export interface ModelSource {
  readonly scene: (url: string) => Effect.Effect<Group, Error>;
  readonly outlines: (url: string) => Effect.Effect<Edges | null>;
  readonly world: (url: string) => Effect.Effect<ArrayBuffer, Error>;
}

export class ModelAssets extends Context.Service<ModelAssets, ModelSource>()('arena/ModelAssets') {}

// GLTF meshes may share geometry, materials, and even a bitmap through
// several textures. Only the owner of the original scene releases them.
function disposeScene(scene: Group) {
  const resources = new Set<{dispose(): void}>();
  const images = new Set<ImageBitmap>();
  scene.traverse(node => {
    if (!(node instanceof Mesh || node instanceof Line || node instanceof Points)) return;
    resources.add(node.geometry);
    if (node instanceof InstancedMesh) resources.add(node);
    if (node instanceof SkinnedMesh) resources.add(node.skeleton);
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      if (resources.has(material)) continue;
      resources.add(material);
      for (const item of Object.values(material)) {
        if (!(item instanceof Texture)) continue;
        resources.add(item);
        if (typeof ImageBitmap !== 'undefined' && item.image instanceof ImageBitmap) images.add(item.image);
      }
    }
  });
  for (const resource of resources) resource.dispose();
  for (const image of images) image.close();
}

function decodeScene(url: string, data: ArrayBuffer) {
  // Three.js does not support interrupting an in-progress parse. Dispose a
  // late result here, before it can enter the cache or reach another view.
  const decode = Effect.callback<Group, Error>((resume, signal) => {
    void new GLTFLoader().parseAsync(data, LoaderUtils.extractUrlBase(url)).then(({scene}) => {
      if (signal.aborted) disposeScene(scene);
      else resume(Effect.succeed(scene));
    }, error => resume(Effect.fail(asError(error))));
  });
  return Effect.acquireRelease(decode, scene => Effect.sync(() => disposeScene(scene)), {interruptible:true});
}

// Readers in a workspace share the original geometry. A viewport clones the
// scene and mutable materials before applying colors, poses or simplification.
export const modelAssetsLayer = Layer.effect(ModelAssets, Effect.gen(function*() {
  const library = yield* DownloadService;
  const link = yield* ResourceLink;
  const provide = Effect.provideContext(Context.make(DownloadService, library).pipe(Context.add(ResourceLink, link)));
  const scope = yield* Effect.scope;
  const scenes = new SharedReads<string, Group>('success');
  const edges = new SharedReads<string, Edges>('success');
  const files = new SharedReads<string, ArrayBuffer>();
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    scenes.clear();
    edges.clear();
    files.clear();
  }));
  // Closing either the viewport or workspace stops this reader. A retained
  // handle cannot restart a request after its workspace has been released.
  const read = <A, E>(task: Effect.Effect<A, E>) => Effect.acquireUseRelease(
    Effect.forkIn(task, scope, {startImmediately:true}),
    fiber => Fiber.join(fiber),
    fiber => Fiber.interrupt(fiber),
  );
  const bytes = (url: string) => files.read(library.cacheKey(url), provide(readBinary(url, data => data, async signal => {
    const response = await fetch(url, {signal});
    if (!response.ok) throw Error('模型资源读取失败');
    return response.arrayBuffer();
  })));
  return {
    scene: url => read(Effect.suspend(() => {
      const model = Effect.flatMap(bytes(url), data => Scope.provide(decodeScene(url, data), scope));
      return scenes.read(library.cacheKey(url), model);
    })),
    outlines: url => read(Effect.suspend(() => {
      const base = url.split(/[?#]/)[0].replace(/\.glb$/, '-edges');
      const bin = base + '.bin', json = base + '.json';
      if (library.asset(url) && !library.asset(bin)) return Effect.succeed(null);
      const manifest = Effect.flatMap(provide(requestResource(json)), response =>
        response.ok ? fromPromise<Edges['manifest']>(() => response.json()) : Effect.fail(Error('轮廓索引读取失败')));
      const key = JSON.stringify([library.cacheKey(bin), library.cacheKey(json)]);
      // Missing optional outlines must not prevent the model from appearing.
      return Effect.catch(edges.read(key, Effect.all({data: bytes(bin), manifest}, {concurrency:'unbounded'})),
        () => Effect.succeed(null));
    })),
    world: url => read(Effect.suspend(() => bytes(url))),
  } satisfies ModelSource;
}));

export const sceneModel = (url: string) => Effect.flatMap(ModelAssets, source => source.scene(url));
export const modelOutlines = (url: string) => Effect.flatMap(ModelAssets, source => source.outlines(url));
export const worldMesh = (url: string) => Effect.flatMap(ModelAssets, source => source.world(url));

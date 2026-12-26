import * as Effect from 'effect/Effect';
import {type Group, InstancedMesh, Line, LoaderUtils, Mesh, Points, SkinnedMesh, Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {asError} from '../core/tasks';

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

export function decodeScene(url: string, data: ArrayBuffer) {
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

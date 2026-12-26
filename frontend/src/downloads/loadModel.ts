import * as Effect from 'effect/Effect';
import type {Group} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {SharedReads} from '../core/files';
import {binaryTask} from './library';

// A hosted tab is bound to one account. Each viewport must clone the scene
// and its mutable materials before applying colors, poses or simplified meshes.
const scenes = new SharedReads<string, Group>('success');

export function sceneModel(url: string) {
  return scenes.read(url, Effect.suspend(() => {
    const loader = new GLTFLoader();
    const model = binaryTask(url,
      data => loader.parseAsync(data, url.slice(0, url.lastIndexOf('/') + 1)),
      () => loader.loadAsync(url));
    return Effect.map(model, gltf => gltf.scene);
  }));
}

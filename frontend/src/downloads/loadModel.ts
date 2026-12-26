import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {loadBinary} from './library';

export function loadGLB(url: string) {
  const loader = new GLTFLoader();
  return loadBinary(url, data => loader.parseAsync(data, url.slice(0, url.lastIndexOf('/')+1)),
    () => loader.loadAsync(url));
}

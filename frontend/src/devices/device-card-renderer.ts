import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createModelDisplayGround } from '../models/model-display-ground';

// One offscreen WebGL context for the entire directory. Resting cards keep
// their last frame in a normal canvas and have no animation loop.
class CardStudio {
  users = 0;
  readonly renderer = new T.WebGLRenderer({ antialias: true });
  readonly scene = new T.Scene();
  readonly camera = new T.PerspectiveCamera(36, 1, 0.01, 18);
  readonly ground = createModelDisplayGround(this.scene, 0, 1, 256);
  readonly environment: T.WebGLRenderTarget;

  constructor() {
    const { renderer, scene } = this;
    renderer.setClearColor('#fffbff');
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    const room = new RoomEnvironment(), pmrem = new T.PMREMGenerator(renderer);
    this.environment = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = this.environment.texture;
    scene.environmentIntensity = 0.65;
    const key = new T.DirectionalLight(0xfff8f0, 2.4);
    key.position.set(1, -2, 3);
    const rim = new T.DirectionalLight(0xe4eaff, 1.8);
    rim.position.set(-2, 1, 2);
    scene.add(key, rim, new T.HemisphereLight(0xffffff, 0x53505a, 0.55));
    this.camera.up.set(0, 0, 1);
  }

  draw(target: CanvasRenderingContext2D, root: T.Group, azimuth: number, elevation: number) {
    const { camera, renderer, scene } = this;
    const { width, height } = target.canvas;
    if (renderer.domElement.width !== width || renderer.domElement.height !== height)
      renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const radius = 1.84 / Math.min(camera.aspect, 1);
    const z = root.position.z;
    camera.position.set(
      radius * Math.cos(elevation) * Math.cos(azimuth),
      radius * Math.cos(elevation) * Math.sin(azimuth),
      z + radius * Math.sin(elevation),
    );
    camera.lookAt(0, 0, z);
    scene.add(root);
    try {
      renderer.render(scene, camera);
      target.drawImage(renderer.domElement, 0, 0);
    } finally {
      scene.remove(root);
    }
  }

  dispose() {
    this.ground.dispose();
    this.environment.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

let studio: CardStudio | undefined;

function release(root: T.Group) {
  root.traverse((obj) => {
    if (!(obj instanceof T.Mesh)) return;
    obj.geometry.dispose();
    for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) mat.dispose();
  });
}

export async function prepareCard(data: ArrayBuffer, signal: AbortSignal) {
  const { scene } = await new GLTFLoader().parseAsync(data, '');
  try {
    signal.throwIfAborted();
    const box = new T.Box3().setFromObject(scene, true);
    const size = box.getSize(new T.Vector3());
    const diameter = size.length();
    if (!(diameter > 0 && Number.isFinite(diameter))) throw Error('设备模型尺寸无效');
    scene.position.sub(box.getCenter(new T.Vector3()));
    const group = new T.Group();
    group.add(scene);
    group.scale.setScalar(1 / diameter);
    group.position.z = size.z / (2 * diameter);
    const room = (studio ??= new CardStudio());
    room.users++;
    return {
      draw: (target: CanvasRenderingContext2D, azimuth: number, elevation: number) =>
        room.draw(target, group, azimuth, elevation),
      dispose() {
        release(group);
        if (--room.users === 0) {
          room.dispose();
          studio = undefined;
        }
      },
    };
  } catch (error) {
    release(scene);
    throw error;
  }
}

import * as Effect from "effect/Effect";
import { StoreError } from "./transport";
import type { PreviewTarget } from "./application/preview";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

async function decode(bytes: ArrayBuffer, format: string) {
  const manager = new T.LoadingManager();
  // Only self-contained models are portable. Never fetch references from inside a model.
  manager.setURLModifier(url => {
    if (url.startsWith("blob:") || url.startsWith("data:")) return url;
    throw new Error("External reference");
  });
  if (format === "GLB") return (await new GLTFLoader(manager).parseAsync(bytes, "")).scene;
  if (format === "OBJ") return new OBJLoader(manager).parse(new TextDecoder().decode(bytes));
  return new T.Mesh(new STLLoader(manager).parse(bytes),
    new T.MeshStandardMaterial({ color: 0xa69bc5, roughness: 0.72, side: T.DoubleSide }));
}

function release(model: T.Object3D) {
  model.removeFromParent();
  const materials = new Set<T.Material>();
  model.traverse(child => {
    if (!(child instanceof T.Mesh || child instanceof T.Line || child instanceof T.Points)) return;
    child.geometry.dispose();
    for (const item of [child.material].flat()) materials.add(item);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof T.Texture) value.dispose();
    material.dispose();
  }
}

export function viewerTarget(canvas: HTMLCanvasElement, format: string): PreviewTarget<T.Object3D> {
  const unsupported = () => new StoreError({reason: "unsupported", message: "当前浏览器未启用 WebGL 2"});
  const open = Effect.gen(function*() {
    const renderer = yield* Effect.acquireRelease(
      Effect.try({try: () => new T.WebGLRenderer({canvas, antialias: true, alpha: true}), catch: unsupported}),
      instance => Effect.sync(() => instance.dispose())
    );
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(36, 1, 0.001, 1000);
    camera.up.set(0, 0, 1);
    const controls = yield* Effect.acquireRelease(
      Effect.try({try: () => new OrbitControls(camera, canvas), catch: unsupported}),
      control => Effect.sync(() => control.dispose())
    );
    const key = new T.DirectionalLight(0xfff8f0, 2.4);
    const rim = new T.DirectionalLight(0xe4eaff, 1.8);
    key.position.set(1, -2, 3);
    rim.position.set(-2, 1, 2);
    scene.add(new T.HemisphereLight(0xffffff, 0x53505a, 0.55), key, rim);
    let environment: T.WebGLRenderTarget | undefined;
    const render = () => renderer.render(scene, camera);
    let radius = 0;
    const reset = () => {
      const halfAngle = T.MathUtils.degToRad(camera.fov / 2);
      const view = Math.min(halfAngle, Math.atan(Math.tan(halfAngle) * camera.aspect));
      const distance = 1.04 * radius / Math.sin(view);
      camera.position.set(0.85, -1.25, 0.92).setLength(distance);
      camera.near = radius * 0.001;
      camera.far = radius * 150;
      camera.updateProjectionMatrix();
      controls.minDistance = radius * 0.03;
      controls.maxDistance = radius * 80;
      controls.target.set(0, 0, 0);
      controls.update();
      render();
    };
    const resize = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      if (radius) render();
    };
    const observer = yield* Effect.acquireRelease(
      Effect.try({try: () => new ResizeObserver(resize), catch: unsupported}),
      observer => Effect.sync(() => {
        observer.disconnect();
        controls.removeEventListener("change", render);
        environment?.dispose();
      })
    );
    observer.observe(canvas);
    controls.addEventListener("change", render);
    return {
      reset,
      attach(model: T.Object3D) {
        scene.add(model);
        if (format === "GLB") {
          // Match Arena's device viewport so dark brushed metal keeps its reflections.
          const pmrem = new T.PMREMGenerator(renderer);
          const room = new RoomEnvironment();
          try {
            environment = pmrem.fromScene(room, 0.04);
            scene.environment = environment.texture;
            scene.environmentIntensity = 0.65;
          } finally {
            room.dispose();
            pmrem.dispose();
          }
        }
        const bounds = new T.Box3().setFromObject(model);
        if (bounds.isEmpty()) throw new Error("Empty model");
        radius = bounds.getBoundingSphere(new T.Sphere()).radius;
        if (!Number.isFinite(radius) || !radius) throw new Error("Invalid bounds");
        model.position.sub(bounds.getCenter(new T.Vector3()));
        resize();
        reset();
      }
    };
  });
  return {open, decode, release};
}

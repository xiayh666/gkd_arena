import * as Effect from "effect/Effect";
import { checked, io, observe } from "./transport";
import { useEffect, useRef, useState } from "react";
import { Box, Button, IconButton, LinearProgress, Tooltip, Typography } from "@mui/material";
import { RotateCcw } from "lucide-react";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import type { FileEntry } from "./catalog";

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

export default function Viewer({ file }: { file: FileEntry }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reset = useRef<() => void>();
  const [state, setState] = useState("loading");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const canvas = canvasRef.current!;
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      setState("unsupported");
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(36, 1, 0.001, 1000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, canvas);
    const key = new T.DirectionalLight(0xfff8f0, 2.4);
    const rim = new T.DirectionalLight(0xe4eaff, 1.8);
    key.position.set(1, -2, 3);
    rim.position.set(-2, 1, 2);
    scene.add(new T.HemisphereLight(0xffffff, 0x53505a, 0.55), key, rim);
    let environment: T.WebGLRenderTarget | undefined;
    const render = () => renderer.render(scene, camera);
    let radius = 0;
    reset.current = () => {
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
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    controls.addEventListener("change", render);
    setState("loading");
    const preview = Effect.scoped(Effect.gen(function*() {
      const bytes = yield* checked(file.download_url, reply => reply.arrayBuffer());
      // Decoders cannot cancel mid-parse. Acquire and register release as a
      // single step so a late model is disposed without touching the renderer.
      const model = yield* Effect.acquireRelease(io(() => decode(bytes, file.format)),
        object => Effect.sync(() => { scene.remove(object); release(object); }));
      yield* Effect.sync(() => {
        scene.add(model);
        if (file.format === "GLB") {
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
        reset.current?.();
        setState("ready");
      });
      yield* Effect.never;
    }));
    const stop = observe(preview, () => {}, () => setState("error"));
    return () => {
      stop();
      observer.disconnect();
      reset.current = undefined;
      controls.removeEventListener("change", render);
      controls.dispose();
      environment?.dispose();
      renderer.dispose();
    };
  }, [file, retry]);

  return <Box sx={{ flex: 1, position: "relative", minHeight: 160, borderRadius: "12px",
    overflow: "hidden", bgcolor: "#f3edf7" }}>
    <Box component="canvas" ref={canvasRef} aria-label={file.name + " 三维预览"}
      onContextMenu={e => e.preventDefault()}
      sx={{ position: "absolute", inset: 0, height: "100%", width: "100%", cursor: "grab",
        "&:active": { cursor: "grabbing" } }}/>
    {state === "loading" && <LinearProgress aria-label="正在载入模型"/>}
    {state === "ready" && <>
      <Tooltip title="重置视角"><IconButton aria-label="重置视角" onClick={() => reset.current?.()}
        sx={{ position: "absolute", right: 8, top: 8, bgcolor: "background.paper" }}><RotateCcw size={18}/></IconButton></Tooltip>
      <Typography variant="caption" sx={{ position: "absolute", bottom: 6, left: 10, pointerEvents: "none",
        color: "text.secondary", bgcolor: "rgba(255,251,255,.8)", px: 1, borderRadius: 1 }}>
        拖动旋转 · 滚轮或双指缩放
      </Typography>
    </>}
    {(state === "unsupported" || state === "error") && <Box sx={{ position: "absolute", inset: 0,
      display: "grid", placeContent: "center", textAlign: "center", px: 2 }}>
      <Typography variant="body2" color="text.secondary">
        {state === "unsupported" ? "当前浏览器未启用 WebGL 2，可下载后查看。" : "暂时无法预览此模型，可直接下载。"}
      </Typography>
      {state === "error" && <Button onClick={() => setRetry(value => value + 1)}>重新加载</Button>}
    </Box>}
  </Box>;
}

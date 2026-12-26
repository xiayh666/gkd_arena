import {resourceResponse} from '../downloads/resources';
import {useThumbnail} from '../downloads/thumbnail';
import {downloads, loadBinary} from '../downloads/library';
import {loadGLB} from '../downloads/loadModel';
import {displayMaterial,updateRobotColors} from "./robot-materials";
import {createRobotSelectionOutline} from "./robot-selection-outline";
import {Box as HeadIcon,Palette,Cpu,Radio,Camera,Video,Radar} from "lucide-react";
import type { Reflector } from "three/addons/objects/Reflector.js";
import {createModelDisplayGround} from "../models/model-display-ground";
import MotorIcon from "../devices/MotorIcon";
import { useEffect, useRef, useState } from "react";
import { Box, ButtonBase, CircularProgress, Typography } from "@mui/material";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { VisualModel } from "../api";
import {
  layoutCircularLabels,
  type LabelPlacement,
  type Point,
} from "../models/label-layout";
import { visibleAnchors } from "../models/visible-anchors";
const edgeCache = new Map<
  string,
  Promise<{
    data: ArrayBuffer;
    manifest: Record<string, { offset: number; count: number }>;
  }>
>();
function loadEdges(url: string) {
  let promise = edgeCache.get(url);
  if (!promise) {
    const base = url.split(/[?#]/)[0].replace(/\.glb$/, "-edges");
    if (downloads.asset(url) && !downloads.asset(base + ".bin")) return Promise.resolve(null);
    promise = Promise.all([
      loadBinary(base + ".bin", data => data, async () => {
        const response = await fetch(base + ".bin");
        if (!response.ok) throw Error("edges");
        return response.arrayBuffer();
      }),
      resourceResponse(base + ".json").then((r) => {
        if (!r.ok) throw Error("edges");
        return r.json();
      }),
    ]).then(([data, manifest]) => ({ data, manifest }));
    edgeCache.set(url, promise);
    promise.catch(() => edgeCache.delete(url));
  }
  return promise;
}
const modelCache = new Map<
  string,
  Promise<import("three/addons/loaders/GLTFLoader.js").GLTF>
>();
function loadModel(url: string) {
  let promise = modelCache.get(url);
  if (!promise) {
    promise = loadGLB(url);
    modelCache.set(url, promise);
    promise.catch(() => modelCache.delete(url));
  }
  return promise;
}
function partOf(mesh:T.Mesh):string {return mesh.name;}
export interface ModelMarker {
  id: string;
  name: string;
  node: string;
  nodes?: string[];
  detail?: string;
  icon?: "head" | "wheel" | "yaw" | "pitch" | "fold" | "appearance" | "sensor" | "remote" | "camera" | "video" | "lidar";
}
interface Props {
  name: string;
  modelKey?:string;
  compact?:boolean;
  colors?:Record<string,string>;
  meshColors?:Record<string,string>;
  onReady?:()=>void;
  onLoadError?:(message:string)=>void;
  visual?: VisualModel | null;
  markers?: ModelMarker[];
  selected?: string | null;
  onSelect?: (id: string) => void;
  editingParts?: boolean;
  selectedParts?: string[];
  onTogglePart?: (node:string) => void;
  onMeshParts?: (groups:Record<string,string[]>,colors:Record<string,string>)=>void;
}
export default function RobotModel(props: Props) {
  const poster=useThumbnail(props.visual);
  const host = useRef<HTMLDivElement>(null),
    current = useRef(props),
    renderRef = useRef<() => void>(() => {});
  current.current = props;
  const [loading, setLoading] = useState(!!props.visual),
    [error, setError] = useState("");
  const labels = useRef(new Map<string, HTMLElement>());
  const leaders = useRef(new Map<string, SVGPolylineElement>());
  const dots = useRef(new Map<string, SVGCircleElement>());
  useEffect(() => {
    if (!host.current || !props.visual) return;
    const container = host.current;
    let disposed = false,
      root: T.Group | undefined;
    const meshes: T.Mesh[] = [];
    const meshNames:string[]=[];
    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
      });
    } catch {
      setError("无法创建三维视图，请检查 WebGL 支持。");
      setLoading(false);
      current.current.onLoadError?.("无法创建三维视图，请检查 WebGL 支持。");
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor("#fffbff");
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    const canvas = renderer.domElement;
    canvas.dataset.modelSource=props.visual.url;
    canvas.dataset.geometrySource=props.visual.url;
    canvas.dataset.modelRevision=props.visual.model_revision || "";
    canvas.style.cssText =
      "width:100%;height:100%;display:block;touch-action:none";
    canvas.setAttribute("aria-label", "机器人模型画布");
    canvas.draggable=false;
    container.appendChild(canvas);
    let ground:ReturnType<typeof createModelDisplayGround>|undefined;
    let floor: Reflector | undefined;
    let floorGrid: T.GridHelper | undefined;
    const scene = new T.Scene(),
      camera = new T.PerspectiveCamera(36, 1, 0.01, 100);
    camera.up.set(0, 0, 1);
    const orbit = new OrbitControls(camera, canvas);
    orbit.enablePan = true;
    orbit.minDistance = 0.4;
    orbit.maxDistance = 5;
    const environment = new RoomEnvironment(),
      pmrem = new T.PMREMGenerator(renderer),
      env = pmrem.fromScene(environment, 0.04);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.6;
    environment.dispose();
    const key = new T.DirectionalLight(0xfff4e8, 2);
    key.position.set(2, -3, 4);
    scene.add(key);
    const rim = new T.DirectionalLight(0xb8c8ff, 1.2);
    rim.position.set(-3, 2, 2);
    scene.add(rim);
    scene.add(new T.HemisphereLight(0xe9e9ff, 0x242632, 0.4));
    let interacting = false,
      signature = "",
      regions: ReturnType<typeof visibleAnchors> = {
        regions: [],
        bounds: null,
      };
    let previous = new Map<string, LabelPlacement>();
    const previousAnchors = new Map<string, Point>();
    let selectionOutline: ReturnType<typeof createRobotSelectionOutline> | undefined;
    const structureLines: T.LineSegments[] = [];
    const selectionLines = new Map<T.Mesh, T.LineSegments>();
    const ids: T.MeshBasicMaterial[] = [];
    const target = new T.WebGLRenderTarget(256, 256, { depthBuffer: true });
    const usableHeight = () => Math.max(120, container.clientHeight);
    const hide = () => {
      for (const e of labels.current.values()) e.style.visibility = "hidden";
      for (const e of leaders.current.values()) e.style.visibility = "hidden";
      for (const e of dots.current.values()) e.style.visibility = "hidden";
    };
    const render = () => {
      if (disposed || !container.clientHeight || !container.clientWidth) return;
      const width = container.clientWidth,
        height = usableHeight();
      updateRobotColors(meshes,current.current.colors,current.current.meshColors);
      const activeMarker = current.current.markers?.find(m=>m.id===current.current.selected);
      const selectedNodes = new Set(current.current.selectedParts ?? activeMarker?.nodes ?? (activeMarker ? [activeMarker.node] : []));
      for (const mesh of meshes) {
        const isSelected = selectedNodes.has(partOf(mesh));
        const material = mesh.material as T.MeshStandardMaterial;
        material.emissive.set(isSelected ? 0x392a68 : 0);
        material.emissiveIntensity = 0.3;
        let line = selectionLines.get(mesh);
        if (!line && isSelected) {
          const source = structureLines.find(edge => edge.parent === mesh);
          if (source) {
            line = new T.LineSegments(source.geometry.clone(), new T.LineBasicMaterial({
              color: 0x8b5cf6, transparent: true, opacity: 0.95, depthTest: true,
            }));
            line.renderOrder = 2;
            mesh.add(line);
            selectionLines.set(mesh, line);
          }
        }
        if (line) line.visible = isSelected;
      }
      renderer.setViewport(0, container.clientHeight - height, width, height);
      renderer.render(scene, camera);
      if (root && selectedNodes.size) {
        selectionOutline ??= createRobotSelectionOutline();
        selectionOutline.render(renderer, scene, camera, meshes, selectedNodes, [
          ...structureLines,
          ...selectionLines.values(),
          ...(floor ? [floor] : []),
          ...(floorGrid ? [floorGrid] : []),
        ]);
      }
      hide();
      if (!root || interacting) return;
      const next =
        camera.matrixWorld.elements.join(",") +
        camera.projectionMatrix.elements.join(",") +
        width +
        "," +
        height;
      if (next !== signature) {
        const w = 256,
          h = Math.max(64, Math.round((w * height) / width));
        target.setSize(w, h);
        const originals = meshes.map((m) => m.material),
          tone = renderer.toneMapping;
        try {
          meshes.forEach((mesh, i) => {
            if (!ids[i]) {
              ids[i] = new T.MeshBasicMaterial({ toneMapped: false });
              ids[i].color.setRGB(
                (((meshNames.indexOf(partOf(mesh))+1)) & 255) / 255,
                (((meshNames.indexOf(partOf(mesh))+1)) >> 8) / 255,
                0,
                T.LinearSRGBColorSpace,
              );
            }
            mesh.material = ids[i];
          });
          if (floor) floor.visible = false;
          if (floorGrid) floorGrid.visible = false;
          structureLines.forEach((line) => (line.visible = false));
          selectionLines.forEach((line) => (line.visible = false));
          renderer.toneMapping = T.NoToneMapping;
          renderer.setRenderTarget(target);
          renderer.setViewport(0, 0, w, h);
          renderer.setClearColor(0x000000);
          renderer.render(scene, camera);
          const pixels = new Uint8Array(w * h * 4);
          renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
          regions = visibleAnchors(
            pixels,
            w,
            h,
            meshNames,
            width,
            height,
            previousAnchors,
          );
          for (const r of regions.regions)
            previousAnchors.set(r.node, r.anchor);
          signature = next;
        } finally {
          meshes.forEach((m, i) => (m.material = originals[i]));
          renderer.toneMapping = tone;
          if (floor) floor.visible = true;
          if (floorGrid) floorGrid.visible = true;
          structureLines.forEach((line) => (line.visible = true));
          selectionLines.forEach((line, mesh) => (line.visible = selectedNodes.has(partOf(mesh))));
          renderer.setRenderTarget(null);
          renderer.setClearColor("#fffbff");
          renderer.setViewport(
            0,
            container.clientHeight - height,
            width,
            height,
          );
        }
      }
      if (!regions.bounds) return;
      const sites = (current.current.markers || []).flatMap((marker) => {
        const region = regions.regions.find((r) => (marker.nodes || [marker.node]).includes(r.node));
        const label = labels.current.get(marker.id);
        if (label) {
          label.style.width = "max-content";
          label.style.maxWidth = Math.max(1, width - 32) + "px";
          label.style.minWidth = Math.min(200, Math.max(1, width - 32)) + "px";
        }
        const bounds = label?.getBoundingClientRect();
        return region
          ? [
              {
                id: marker.id,
                anchor: region.anchor,
                width: Math.ceil(bounds?.width || 200),
                height: Math.ceil(bounds?.height || 56),
                priority: marker.id === current.current.selected ? 100 : 0,
              },
            ]
          : [];
      });
      const placed = layoutCircularLabels(
        sites,
        { width, height, model: regions.bounds, top: 24, bottom: height - 16 },
        previous,
      );
      previous = new Map(placed.map((p) => [p.id, p]));
      for (const placement of placed) {
        const element = labels.current.get(placement.id),
          line = leaders.current.get(placement.id),
          dot = dots.current.get(placement.id);
        if (element) {
          element.style.left = placement.left + "px";
          element.style.top = placement.top + "px";
          element.style.width = placement.right - placement.left + "px";
          element.style.transform = "none";
          element.style.visibility = "visible";
        }
        if (line) {
          line.setAttribute(
            "points",
            placement.points.map((p) => p.x + "," + p.y).join(" "),
          );
          line.style.visibility = "visible";
        }
        if (dot) {
          dot.setAttribute("cx", String(placement.anchor.x));
          dot.setAttribute("cy", String(placement.anchor.y));
          dot.style.visibility = "visible";
        }
      }
      canvas.dataset.labels = String(placed.length);
      canvas.dataset.silhouette = JSON.stringify(regions.bounds);
    };
    renderRef.current = render;
    const resize = () => {
      const w = container.clientWidth,
        h = container.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / usableHeight();
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    orbit.addEventListener("change", render);
    orbit.addEventListener("start", () => {
      interacting = true;
      hide();
    });
    orbit.addEventListener("end", () => {
      interacting = false;
      render();
    });
    let defaultPosition:T.Vector3|undefined,defaultTarget:T.Vector3|undefined;
    const cameraFlight=(event:Event)=>{
      if(!defaultPosition||!defaultTarget)return;
      event.preventDefault();
      const request=(event as CustomEvent<{forward:boolean;prepare:()=>void;update?:(progress:number)=>void;finish?:()=>void}>).detail;
      const fromTarget=orbit.target.clone(),fromOffset=camera.position.clone().sub(fromTarget);
      const toOffset=defaultPosition.clone().sub(defaultTarget);
      // Enter along the existing viewing axis. An additional orbit would
      // bend the path away from the card-to-workbench movement.
      if(request.forward)toOffset.multiplyScalar(1.14);
      const direction=fromOffset.clone().normalize(),turn=new T.Quaternion().setFromUnitVectors(direction,toOffset.clone().normalize()),rotation=new T.Quaternion();
      const apply=(t:number)=>{
        canvas.dataset.viewResetProgress=String(t);
        orbit.target.lerpVectors(fromTarget,defaultTarget!,t);
        camera.position.copy(direction).applyQuaternion(rotation.identity().slerp(turn,t)).multiplyScalar(T.MathUtils.lerp(fromOffset.length(),toOffset.length(),t)).add(orbit.target);
        orbit.update();render();
        canvas.dataset.cameraPosition=JSON.stringify(camera.position.toArray());
      };
      // Measure the default crop without presenting it, then let the route's
      // Material animation clock drive both the camera and the shared surface.
      if(!request.forward){apply(1);request.prepare();}
      interacting=true;apply(0);orbit.enabled=false;
      request.update=apply;
      let finished=false;
      request.finish=()=>{if(finished)return;finished=true;interacting=false;apply(1);orbit.enabled=true;};
    };
    canvas.addEventListener('robot-camera-flight',cameraFlight);
    let down: [number, number] | null = null;
    const pointerDown = (e: PointerEvent) => {
      down = [e.clientX, e.clientY];
    };
    const pointerUp = (e: PointerEvent) => {
      if (e.button!==0 || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4)
        return;
      down = null;
      const box = canvas.getBoundingClientRect(),
        ray = new T.Raycaster();
      ray.setFromCamera(
        new T.Vector2(
          ((e.clientX - box.left) / box.width) * 2 - 1,
          (-(e.clientY - box.top) / usableHeight()) * 2 + 1,
        ),
        camera,
      );
      const hit = ray.intersectObjects(meshes, false)[0];
      if (!hit) return;
      const node=partOf(hit.object as T.Mesh);
      canvas.dataset.lastPickedPart=node;
      if(current.current.editingParts){current.current.onTogglePart?.(node);return;}
      const marker = current.current.markers?.find(m=>(m.nodes || [m.node]).includes(node));
      if (marker) current.current.onSelect?.(marker.id);
    };
    const clearSelection=()=>{current.current={...current.current,selected:null,selectedParts:[],editingParts:false};render();};
    canvas.addEventListener('robot-clear-selection',clearSelection);
    canvas.addEventListener("pointerdown", pointerDown);
    canvas.addEventListener("pointerup", pointerUp);
    const release = (group: T.Object3D) =>
      group.traverse((o) => {
        const mesh = o as T.Mesh;
        if (o instanceof T.LineSegments) mesh.geometry?.dispose();
        if (mesh.material)
          for (const material of Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material])
            material.dispose();
      });
    setLoading(true);
    setError("");
    void Promise.all([
      loadModel(props.visual.url),
      loadEdges(props.visual.url).catch(() => null),
    ])
      .then(([gltf, edges]) => {
        if (disposed) {
          return;
        }
        root = gltf.scene.clone(true);
        const groups:Record<string,string[]>={};
        const sourceColors:Record<string,string>={};
        const visual=props.visual!;
        const nodes=new Set(visual.nodes);
        root.traverse(o=>{
          if(!(o instanceof T.Mesh))return;
          const material=displayMaterial(o.material,visual);
          o.material=material;
          let part:T.Object3D|null=o;
          while(part&&!nodes.has(part.name))part=part.parent;
          o.userData.protoPart=part?.name||o.name;
          o.userData.baseColor=material.color.clone();
          (groups[o.userData.protoPart]??=[]).push(o.name);
          sourceColors[o.name]='#'+material.color.getHexString();
          meshNames.push(o.name);
          meshes.push(o);
        });
        current.current.onMeshParts?.(groups,sourceColors);
        root.rotation.x = Math.PI / 2;
        scene.add(root);
        // Geometry crease extraction happens once in the asset pipeline, never on UI entry.
        if (edges)
          for (const mesh of meshes) {
            const entry = edges.manifest[mesh.name];
            if (!entry) continue;
            const geometry = new T.BufferGeometry();
            geometry.setAttribute(
              "position",
              new T.BufferAttribute(
                new Float32Array(edges.data, entry.offset, entry.count),
                3,
              ),
            );
            const line = new T.LineSegments(
              geometry,
              new T.LineBasicMaterial({
                color: 0xa4a8b2,
                transparent: true,
                opacity: 0.32,
                depthTest: true,
              }),
            );
            line.renderOrder = 1;
            mesh.add(line);
            structureLines.push(line);
          }
        const box = new T.Box3().setFromObject(root),
          center = box.getCenter(new T.Vector3()),
          size = box.getSize(new T.Vector3());
        ground=createModelDisplayGround(scene,box.min.z);
        floor=ground.floor;floorGrid=ground.grid;
        orbit.maxPolarAngle = Math.PI / 2 - 0.03;
        orbit.target.copy(center);
        const distance = size.length() * 1.65;
        camera.position
          .copy(center)
          .add(
            new T.Vector3(1.1, -1.4, 0.9).normalize().multiplyScalar(distance),
          );
        defaultPosition=camera.position.clone();defaultTarget=orbit.target.clone();
        orbit.update();
        resize();
        render();
        canvas.dataset.ready = "true";
        setLoading(false);
        current.current.onReady?.();
      })
      .catch(() => {
        if (!disposed) {
          setLoading(false);
          setError("模型加载失败，请刷新重试。");
          current.current.onLoadError?.("模型加载失败，请刷新重试。");
        }
      });
    return () => {
      disposed = true;
      renderRef.current = () => {};
      canvas.removeEventListener('robot-camera-flight',cameraFlight);
      observer.disconnect();
      orbit.dispose();
      canvas.removeEventListener("pointerdown", pointerDown);
      canvas.removeEventListener("pointerup", pointerUp);
      canvas.removeEventListener('robot-clear-selection',clearSelection);
      if (root) release(root);
      ground?.dispose();
      selectionOutline?.dispose();
      target.dispose();
      ids.forEach((m) => m.dispose());
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      canvas.remove();
    };
  }, [props.modelKey||props.visual?.url]);
  useEffect(() => {
    const canvas=host.current?.querySelector('canvas');
    if(canvas){canvas.dataset.modelSource=props.visual?.url||'';canvas.dataset.modelRevision=props.visual?.model_revision||'';canvas.dataset.selectedParts=JSON.stringify(props.selectedParts||[]);canvas.dataset.editingParts=String(!!props.editingParts);canvas.style.cursor=props.editingParts?'crosshair':'grab';}
    renderRef.current();
  }, [props.selected, props.markers, props.visual?.model_revision, props.selectedParts, props.editingParts,props.colors,props.meshColors]);
  return (
    <Box
      onDragStartCapture={event=>event.preventDefault()}
      sx={{
        userSelect: "none",
        height: "100%",
        position: "relative",
        minHeight: props.compact ? 0 : 480,
        bgcolor: "#fffbff",
      }}
    >
      <Box
        ref={host}
        aria-label="机器人三维预览"
        sx={{ height: "100%", minHeight: props.compact ? 0 : 480 }}
      />
      <Box
        component="svg"
        aria-hidden="true"
        sx={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          pointerEvents: "none",
          overflow: "hidden",
        }}
      >
        {(props.markers || []).map((marker) => (
          <g key={marker.id}>
            <polyline
              ref={(element) => {
                if (element) leaders.current.set(marker.id, element);
                else leaders.current.delete(marker.id);
              }}
              fill="none"
              stroke={
                props.selected === marker.id ? "#6750a4" : "rgba(73,69,79,.65)"
              }
              strokeWidth={props.selected === marker.id ? 2 : 1}
              style={{ visibility: "hidden" }}
            />
            <circle
              ref={(element) => {
                if (element) dots.current.set(marker.id, element);
                else dots.current.delete(marker.id);
              }}
              r="3"
              fill={props.selected === marker.id ? "#6750a4" : "#625b71"}
              style={{ visibility: "hidden" }}
            />
          </g>
        ))}
      </Box>
      {props.visual &&
        (props.markers || []).map((marker) => (
          <ButtonBase
            key={marker.id}
            ref={(element) => {
              if (element) labels.current.set(marker.id, element);
              else labels.current.delete(marker.id);
            }}
            aria-label={"定位 " + marker.name}
            aria-pressed={props.selected === marker.id}
            onClick={() => props.onSelect?.(marker.id)}
            sx={{
              position: "absolute",
              pointerEvents: props.editingParts ? "none" : "auto",
              visibility: "hidden",
              width: "max-content",
              minWidth: 200,
              minHeight: 56,
              py: 1,
              px: 1.5,
              gap: 1.25,
              borderRadius: "12px",
              textAlign: "left",
              justifyContent: "flex-start",
              bgcolor: props.selected === marker.id ? "#eaddff" : "#fff",
              color: "#1d1b20",
              boxShadow:
                props.selected === marker.id
                  ? "0 3px 12px rgba(103,80,164,.22)"
                  : "0 2px 8px rgba(29,27,32,.12)",
              border: "1px solid",
              borderColor:
                props.selected === marker.id ? "primary.main" : "#e4e0eb",
              "&:hover": { bgcolor: "#f3edf7" },
              "&.Mui-focusVisible": {
                outline: "2px solid #6750a4",
                outlineOffset: 2,
              },
            }}
          >
            <Box
              sx={{
                width: 32,
                height: 32,
                flexShrink: 0,
                borderRadius: "50%",
                display: "grid",
                placeItems: "center",
                bgcolor:
                  props.selected === marker.id ? "primary.main" : "#eee8f4",
                color: props.selected === marker.id ? "#fff" : "primary.main",
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <>{marker.icon==="head" ? <HeadIcon size={24}/> : marker.icon==="appearance" ? <Palette size={24}/> : marker.icon==="lidar" ? <Radar size={24}/> : marker.icon==="camera" ? <Camera size={24}/> : marker.icon==="video" ? <Video size={24}/> : marker.icon==="sensor" ? <Cpu size={24}/> : marker.icon==="remote" ? <Radio size={24}/> : <MotorIcon size={24}/>}</>
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography
                component="span"
                sx={{
                  display: "block",
                  fontSize: 15,
                  fontWeight: 700,
                  lineHeight: 1.8,
                  overflowWrap: "anywhere",
                }}
              >
                {marker.name}
              </Typography>
            </Box>
          </ButtonBase>
        ))}
      {loading && poster && <Box component="img" draggable={false} onDragStart={event=>event.preventDefault()} src={poster} alt="机器人预览" sx={{position:"absolute",inset:0,width:"100%",height:"100%",objectFit:"contain",bgcolor:"background.default",pointerEvents:"none"}}/>}
      {loading && (
        <CircularProgress
          aria-label="加载机器人模型"
          size={28}
          sx={{
            position: "absolute",
            left: "50%",
            top: "50%",
            color: "#6750a4",
          }}
        />
      )}
      {(!props.visual || error) && (
        <Typography
          sx={{
            position: "absolute",
            top: "45%",
            width: "100%",
            textAlign: "center",
            color: "#625b71",
          }}
        >
          {error || "此机器人尚未关联三维模型。"}
        </Typography>
      )}
    </Box>
  );
}

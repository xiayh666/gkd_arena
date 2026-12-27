import {createRobotSelectionOutline} from '../robots/robot-selection-outline';
import {bindPose} from '../simulation/pose';
import {motionMaterial, motionModel, softwareGraphics} from '../simulation/display';
import type {SimulationFrame} from '../simulation/runtime';
import {ViewResources} from '../core/ViewResources';
import type {Application} from '../core/application';
import {sceneModel, worldMesh, type ModelAssets} from '../downloads/loadModel';
import {displayMaterial} from "../robots/robot-materials";
import * as T from "three";
import {preserveCamera} from "./scene-camera";
import {scaleFromDrag} from "./transform";
import {primitiveGeometry} from "./scene-primitives";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import {STLLoader} from "three/addons/loaders/STLLoader.js";
import type { ObjectGeometry, SceneInstance, SceneObject, SceneTransform, VisualModel, SceneWorld } from "../api";
import {PartFaults, type FaultPart} from './part-faults';
export type TransformMode = TransformControls['mode'];
export type Pose = SceneTransform | Required<Pick<SceneTransform, 'scale'>>;
interface HandleDrag {
  object:T.Object3D;
  axis:TransformControls['axis'];
  mode:TransformMode;
  position:T.Vector3;
  rotation:T.Euler;
  scale:NonNullable<SceneTransform['scale']>;
  geometry?:ObjectGeometry;
}
function components({x, y, z}:T.Vector3):T.Vector3Tuple {
  return [x, y, z];
}
function readPose(object:T.Object3D):Pose {
  const {x:roll_rad, y:pitch_rad, z:yaw_rad} = object.rotation;
  return {translation_m:components(object.position), roll_rad, pitch_rad, yaw_rad};
}
export class SceneView {
  readonly scene = new T.Scene();
  readonly camera = new T.PerspectiveCamera(45, 1, 0.01, 10000);
  readonly renderer: T.WebGLRenderer;
  readonly orbit: OrbitControls;
  readonly transform: TransformControls;
  private environment: T.Mesh | null = null;
  private worldKey = "";
  private readonly worldLoad: ViewResources<'world', ModelAssets>;
  private readonly modelLoads: ViewResources<T.Group, ModelAssets>;
  private synced=false;
  private worldAssigned=false;
  private readyReported=false;
  private renderNeeded=true;
  private fence:WebGLSync|null=null;
  private rendered?:SimulationFrame;
  private software=false;
  private nextDraw=0;
  private syncKey="";
  private objects = new Map<string, T.Group>();
  private poseBindings = new Map<T.Group,ReturnType<typeof bindPose>>();
  private simulation?:SimulationFrame;
  private readonly faults = new PartFaults(this.objects);
  private tracking?:string;
  private trackedPosition?:T.Vector3;
  private cameraRevision = 0;
  private observer: ResizeObserver;
  private down: { x: number; y: number; drag: boolean } | null = null;
  private gesture: {button:number;x:number;y:number;lastX:number;lastY:number;pivot:T.Vector3;object?:T.Group;position?:T.Vector3;yaw?:number;point?:T.Vector3;shift:boolean;buttons:number} | null = null;
  private handleDrag?:HandleDrag;
  private selectedGeometry?:ObjectGeometry;
  private scaleSnap = false;
  private disposed = false;
  private selected: string | null = null;
  private parts = new Set<string>();
  private outline?: ReturnType<typeof createRobotSelectionOutline>;
  private contextDown: {x:number; y:number; pointer:number}|null = null;
  private disabled = false;
  constructor(
    private host: HTMLElement,
    private select: (id: string | null, motor?: string) => void,
    private commit: (id: string, pose: Pose) => void,
    private colors: {
      background: string;
      primary: string;
      text: string;
      preview?: boolean;
      realtime?:boolean;
      modelError?:()=>void;
      ready?:()=>void;
      onObjectMenu?:(id:string|null,x:number,y:number,mesh?:string)=>void;
    },
    consume: Application<ModelAssets>['consume'],
  ) {
    this.worldLoad = new ViewResources(consume);
    this.modelLoads = new ViewResources(consume, pending => {
      this.renderer.domElement.dataset.modelsLoading = String(pending);
    });
    this.renderer = new T.WebGLRenderer({ antialias: !colors.realtime });
    this.software=!!colors.realtime&&softwareGraphics(this.renderer);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.software ? .68 : colors.realtime ? 1.25 : 2));
    this.renderer.setClearColor(colors.background);
    this.renderer.domElement.setAttribute("aria-label", "三维场景画布");
    this.renderer.domElement.style.cssText =
      "display:block;width:100%;height:100%;touch-action:none";
    host.appendChild(this.renderer.domElement);
    // Watch the whole gesture in capture phase, before either camera controller.
    this.renderer.domElement.addEventListener('pointerdown',this.menuDown,true);
    this.renderer.domElement.addEventListener('pointermove',this.menuMove,true);
    this.renderer.domElement.addEventListener('pointerup',this.menuUp,true);
    this.renderer.domElement.addEventListener('pointercancel',this.menuCancel,true);
    this.camera.up.set(0, 0, 1);
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = !!colors.preview;
    this.orbit.enabled = !!colors.preview;
    this.orbit.maxDistance = 2000;
    this.orbit.minDistance = 0.15;
    this.orbit.mouseButtons = {
      LEFT: colors.preview ? T.MOUSE.ROTATE : (null as unknown as T.MOUSE),
      MIDDLE: T.MOUSE.DOLLY,
      RIGHT: T.MOUSE.PAN,
    };
    this.transform = new TransformControls(
      this.camera,
      this.renderer.domElement,
    );
    this.transform.setSpace("world");
    this.scene.add(this.transform.getHelper());
    this.scene.add(new T.HemisphereLight(0xffffff, 0x657080, 3));
    const sun = new T.DirectionalLight(0xffffff, 3);
    sun.position.set(4, -3, 8);
    this.scene.add(sun);
    const grid = new T.GridHelper(20, 20, 0x8c96ac, 0xd1d6e0);
    grid.rotation.x = Math.PI / 2;
    if (!colors.preview) {
      this.scene.add(grid);
      this.scene.add(new T.AxesHelper(1));
    } else {
      grid.dispose();
    }
    this.orbit.addEventListener("change",()=>{this.renderNeeded=true;});
    this.transform.addEventListener("change",()=>{this.renderNeeded=true;});
    this.reset();
    this.transform.addEventListener("objectChange", () => {
      const drag = this.handleDrag;
      if (!drag || drag.mode !== 'scale') return;
      const proposed = components(drag.object.scale);
      drag.object.scale.fromArray(scaleFromDrag(drag, drag.axis, proposed, this.scaleSnap));
      this.renderNeeded = true;
    });
    this.transform.addEventListener("dragging-changed", (event) => {
      this.orbit.enabled = !!this.colors.preview && !event.value;
      const {object, axis, mode} = this.transform;
      if (event.value) {
        if (!object || this.disabled) return;
        this.handleDrag = {object, axis, mode, geometry:this.selectedGeometry,
          position:object.position.clone(), rotation:object.rotation.clone(), scale:components(object.scale)};
        if (this.down) this.down.drag = true;
        return;
      }
      const drag = this.handleDrag;
      this.handleDrag = undefined;
      if (!drag || this.disabled || !this.selected || drag.object !== object) return;
      if (drag.mode === 'scale') {
        const scale = components(object.scale);
        if (scale.some((value, i) => value !== drag.scale[i])) this.commit(this.selected, {scale});
      } else if (!object.position.equals(drag.position) || !object.rotation.equals(drag.rotation)) {
        this.commit(this.selected, readPose(object));
      }
    });
    if(!colors.preview){
      const canvas=this.renderer.domElement;
      canvas.addEventListener('pointerdown',this.webotsDown,true);
      canvas.addEventListener('pointermove',this.webotsMove,true);
      canvas.addEventListener('pointerup',this.webotsUp,true);
      canvas.addEventListener('pointercancel',this.cancelDrag,true);
      canvas.addEventListener('lostpointercapture',this.cancelDrag,true);
      canvas.addEventListener('wheel',this.webotsWheel,{capture:true,passive:false});
      window.addEventListener('blur',this.cancelDrag);
    }
    this.renderer.domElement.addEventListener("pointerdown", this.pointerDown);
    this.renderer.domElement.addEventListener("pointerup", this.pointerUp);
    this.renderer.domElement.addEventListener("contextmenu", this.context);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.resize();
    this.renderer.setAnimationLoop(() => {
      if (this.disposed) return;
      const visible=!!host.clientWidth&&!!host.clientHeight;
      if(visible){
        if(this.orbit.enabled)this.orbit.update();
        // Static authoring scenes need no continuous multi-million-face redraw.
        // Preserve the operator's input deadline rather than relaxing it.
        if(this.renderNeeded&&performance.now()>=this.nextDraw&&this.gpuAvailable()){
          this.renderScene();this.renderNeeded=false;
          this.rendered=this.simulation;
          this.renderer.domElement.dataset.triangles=String(this.renderer.info.render.triangles);
          if(this.simulation){
            this.nextDraw=performance.now()+(this.software?80:0);
            const gl=this.renderer.getContext() as WebGL2RenderingContext;
            this.fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
          }
          this.renderer.domElement.dataset.renderCount=String(Number(this.renderer.domElement.dataset.renderCount||0)+1);}
      }
      if(!this.readyReported && this.synced && this.worldAssigned && this.worldLoad.ready &&
          this.modelLoads.ready && (!visible || !this.renderNeeded)){
        // A persisted layout may have another tab selected; still prepare its GPU resources.
        if(!visible)this.renderer.render(this.scene,this.camera);
        this.readyReported=true;this.renderer.domElement.dataset.ready="true";this.colors.ready?.();
      }
    });
  }
  // Don't enqueue another CAD frame behind a slow GPU. The next draw
  // always uses the most recent poses received from the physics worker.
  private gpuAvailable(){
    if(!this.fence)return true;
    const gl=this.renderer.getContext() as WebGL2RenderingContext;
    if(gl.clientWaitSync(this.fence,0,0)===gl.TIMEOUT_EXPIRED)return false;
    gl.deleteSync(this.fence);
    this.fence=null;
    return true;
  }
  private rayAt(x:number,y:number){
    const rect=this.renderer.domElement.getBoundingClientRect(),ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2((x-rect.left)/rect.width*2-1,-(y-rect.top)/rect.height*2+1),this.camera);return ray;
  }
  private objectAt(x:number,y:number){
    const hit=this.rayAt(x,y).intersectObjects([...this.objects.values()],true)[0];
    let object:T.Object3D|null=hit?.object||null;
    while(object&&!object.userData.instanceId)object=object.parent;
    return {group:object as T.Group|null, mesh:hit?.object.name};
  }
  private selectAt(x:number,y:number) {
    const {group,mesh} = this.objectAt(x,y);
    const id = group?.userData.instanceId ?? null;
    this.select(id, id && mesh ? this.faults.motorAt(id,mesh) : undefined);
  }
  private menuDown=(e:PointerEvent)=>{
    this.contextDown=this.colors.onObjectMenu&&e.button===2&&!e.shiftKey&&!e.altKey&&e.buttons===2
      ? {x:e.clientX,y:e.clientY,pointer:e.pointerId}:null;
  };
  private menuMove=(e:PointerEvent)=>{
    const down=this.contextDown;
    if(down&&(e.buttons!==2||Math.hypot(e.clientX-down.x,e.clientY-down.y)>=4))this.contextDown=null;
  };
  private menuCancel=()=>{ this.contextDown=null; };
  private menuUp=(e:PointerEvent)=>{
    const down=this.contextDown;
    this.contextDown=null;
    if(!down||down.pointer!==e.pointerId||e.button!==2||e.shiftKey||e.altKey||this.transform.dragging||
       Math.hypot(e.clientX-down.x,e.clientY-down.y)>=4)return;
    const {group,mesh} = this.objectAt(e.clientX,e.clientY);
    this.colors.onObjectMenu?.(group?.userData.instanceId??null,e.clientX,e.clientY,mesh);
  };
  private webotsDown=(e:PointerEvent)=>{
    if(e.pointerType==='touch'){this.orbit.enabled=true;return;}
    this.orbit.enabled=false;
    if(e.altKey)return;
    const canvas=this.renderer.domElement;
    // Axis handles retain their native TransformControls hit-testing and drag lifecycle.
    if(!e.shiftKey&&e.button===0&&this.transform.object){
      const rect=canvas.getBoundingClientRect();
      this.transform.pointerHover({x:(e.clientX-rect.left)/rect.width*2-1,y:-(e.clientY-rect.top)/rect.height*2+1,button:0} as PointerEvent);
      if(this.transform.axis)return;
    }
    e.preventDefault();e.stopImmediatePropagation();
    if(this.gesture){this.gesture.buttons=e.buttons;return;}
    const hit=this.objectAt(e.clientX,e.clientY).group,object=e.shiftKey&&!this.disabled?(hit||this.objects.get(this.selected||'')):undefined;
    if(e.shiftKey&&!object)return;
    if(object){this.selected=object.userData.instanceId;this.select(this.selected);}
    const pivot=hit?new T.Box3().setFromObject(hit).getCenter(new T.Vector3()):this.camera.position.clone();
    const point=object?this.rayAt(e.clientX,e.clientY).ray.intersectPlane(new T.Plane(new T.Vector3(0,0,1),-object.position.z),new T.Vector3())||undefined:undefined;
    this.gesture={button:e.button,buttons:e.buttons,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,pivot,object,position:object?.position.clone(),yaw:object?.rotation.z,point,shift:e.shiftKey};
    canvas.setPointerCapture(e.pointerId);
  };
  private webotsMove=(e:PointerEvent)=>{
    if(this.gesture)this.renderNeeded=true;
    const g=this.gesture;if(!g)return;
    e.preventDefault();e.stopImmediatePropagation();
    const dx=e.clientX-g.lastX,dy=e.clientY-g.lastY;g.lastX=e.clientX;g.lastY=e.clientY;g.buttons=e.buttons;
    const middle=g.button===1||(e.buttons&3)===3;
    if(g.object&&g.position){
      if(this.disabled)return;
      const snap=this.transform.translationSnap,angleSnap=this.transform.rotationSnap;
      if(middle){const z=g.position.z-(e.clientY-g.y)*this.camera.position.distanceTo(g.position)*.002;g.object.position.z=snap?Math.round(z/snap)*snap:z;}
      else if(g.button===2){let yaw=g.yaw!+(e.clientX-g.x)*.01;if(angleSnap)yaw=Math.round(yaw/angleSnap)*angleSnap;g.object.rotation.z=yaw;}
      else if(g.point){const point=this.rayAt(e.clientX,e.clientY).ray.intersectPlane(new T.Plane(new T.Vector3(0,0,1),-g.position.z),new T.Vector3());if(point){g.object.position.copy(g.position).add(point.sub(g.point));if(snap){g.object.position.x=Math.round(g.object.position.x/snap)*snap;g.object.position.y=Math.round(g.object.position.y/snap)*snap;}}}
    }else if(middle){
      this.zoomCamera(dy*.01);this.camera.rotateZ(-dx*.005);
    }else if(g.button===2){
      const scale=2*this.camera.position.distanceTo(this.orbit.target)*Math.tan(T.MathUtils.degToRad(this.camera.fov/2))/this.host.clientHeight;
      const offset=new T.Vector3(-dx*scale,dy*scale,0).applyQuaternion(this.camera.quaternion);
      this.camera.position.add(offset);this.orbit.target.add(offset);
    }else{
      const yaw=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1),-dx*.005);
      const right=new T.Vector3(1,0,0).applyQuaternion(this.camera.quaternion).applyQuaternion(yaw);
      const rotation=new T.Quaternion().setFromAxisAngle(right,-dy*.005).multiply(yaw);
      this.camera.position.sub(g.pivot).applyQuaternion(rotation).add(g.pivot);
      this.camera.quaternion.premultiply(rotation);
      const distance=Math.max(this.camera.position.distanceTo(this.orbit.target),.15);
      this.orbit.target.copy(this.camera.position).addScaledVector(this.camera.getWorldDirection(new T.Vector3()),distance);
    }
    this.camera.updateMatrixWorld();
  };
  private webotsUp=(e:PointerEvent)=>{
    const g=this.gesture;if(!g)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(e.buttons){g.buttons=e.buttons;g.button=e.buttons===2?2:e.buttons===4?1:0;return;}
    this.gesture=null;
    this.renderNeeded=true;
    if(g.object&&!this.disabled)this.commit(g.object.userData.instanceId,readPose(g.object));
    else if(g.button===0&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<4)this.selectAt(e.clientX,e.clientY);
    if(this.renderer.domElement.hasPointerCapture(e.pointerId))this.renderer.domElement.releasePointerCapture(e.pointerId);
  };
  private webotsCancel=()=>{this.renderNeeded=true;const g=this.gesture;this.gesture=null;if(g?.object&&g.position){g.object.position.copy(g.position);g.object.rotation.z=g.yaw!;}};
  private zoomCamera(amount:number){this.renderNeeded=true;
    const distance=Math.max(.15,this.camera.position.distanceTo(this.orbit.target));
    const next=T.MathUtils.clamp(distance*Math.exp(amount),.15,2000);
    this.camera.position.addScaledVector(this.camera.getWorldDirection(new T.Vector3()),distance-next);this.camera.updateMatrixWorld();
  }
  private webotsWheel=(e:WheelEvent)=>{
    e.preventDefault();e.stopImmediatePropagation();
    if(this.handleDrag)return;
    if(e.shiftKey){const object=this.objects.get(this.selected||'');if(!object||this.disabled)return;const step=this.transform.translationSnap||.05;object.position.z-=Math.sign(e.deltaY)*step;this.commit(object.userData.instanceId,readPose(object));}
    else this.zoomCamera(e.deltaY*.001);
  };
  private context = (e: Event) => e.preventDefault();
  private pointerDown = (e: PointerEvent) => {
    if (e.button === 0)
      this.down = { x: e.clientX, y: e.clientY, drag: this.transform.dragging };
  };
  private pointerUp = (e: PointerEvent) => {
    const down = this.down;
    this.down = null;
    if (
      e.button !== 0 ||
      !down ||
      down.drag ||
      Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4
    )
      return;
    this.selectAt(e.clientX,e.clientY);
  };
  resize() {
    this.renderNeeded=true;
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }
  preserveEditorCamera() {
    if (this.handleDrag || this.gesture?.object) this.cancelDrag();
    const restore = preserveCamera(this.camera, this.orbit.target);
    const orbitEnabled = this.orbit.enabled;
    return () => {
      if (this.disposed) return;
      this.webotsCancel();
      this.orbit.enabled = orbitEnabled;
      this.cameraRevision++;
      restore();
      this.renderNeeded = true;
    };
  }
  // A model or world requested during play may finish after the editor's
  // camera has been restored. Draw the asset without reframing it then.
  private focusAfterLoad() {
    const revision = this.cameraRevision;
    return () => {
      this.renderNeeded = true;
      if (revision === this.cameraRevision) this.focus(!this.selected);
    };
  }
  follow(id?:string) {
    this.tracking=id;
    this.trackedPosition=undefined;
    if (id) this.focus();
  }
  displayFrame(frame?:SimulationFrame) {
    this.simulation=frame;
    if(!frame||!this.rendered||changedPose(this.rendered,frame))this.renderNeeded=true;
    if (!frame) {
      for(const binding of this.poseBindings.values()) binding.reset();
      this.poseBindings.clear();
      this.follow();
      this.syncKey='';
      return;
    }
    for(const pose of frame.poses) {
      const group=this.objects.get(pose.id);
      if (!group) continue;
      let binding=this.poseBindings.get(group);
      if (!binding || binding.model!==group.children[0]) {
        binding=bindPose(group);
        this.poseBindings.set(group,binding);
      }
      binding.apply(pose);
      if (this.tracking===pose.id) {
        if(this.trackedPosition) {
          const delta=group.position.clone().sub(this.trackedPosition);
          this.camera.position.add(delta);
          this.orbit.target.add(delta);
        }
        this.trackedPosition=group.position.clone();
      }
    }
  }
  sync(instances: SceneInstance[], selected: string | null, disabled: boolean, models:Record<string,VisualModel>={}, objects:SceneObject[]=[], partNames:string[]=[]) {
    const key=JSON.stringify([instances,selected,disabled,models,objects,partNames]);
    if(key===this.syncKey)return;
    // A selection change, draft replacement or simulation lock invalidates a
    // partially dragged handle. Never apply it to a newly attached object.
    if(this.handleDrag)this.cancelDrag();
    this.syncKey=key;this.renderNeeded=true;
    this.selected = selected;
    this.selectedGeometry = objects.find(object => object.id === selected)?.geometry;
    this.parts = new Set(partNames);
    this.disabled = disabled;
    const entities:(SceneInstance|SceneObject)[]=[...instances,...objects];
    const ids = new Set(entities.map((r) => r.id));
    for (const [id, object] of this.objects)
      if (!ids.has(id)) {
        if (this.transform.object === object) this.transform.detach();
        this.modelLoads.drop(object);
        this.poseBindings.delete(object);
        this.scene.remove(object);
        this.release(object);
        this.objects.delete(id);
      }
    for (const instance of entities) {
      const primitive='geometry' in instance?instance:undefined;
      const visual='template' in instance?models[instance.template]:undefined;
      let group = this.objects.get(instance.id);
      if (!group) {
        group = visual||primitive ? new T.Group() : this.proxy(instance.id);
        group.userData.instanceId=instance.id;
        this.objects.set(instance.id, group);
        this.scene.add(group);
      }
      const modelKey=primitive?JSON.stringify([primitive.geometry,primitive.color]):visual?.url || '';
      group.userData.modelRevision=visual?.model_revision;
      // Drive-only copies share the decoded mesh, even if the selected
      // assembly changed while this group was loading.
      if (visual && group.userData.loadedModel && group.userData.modelKey === modelKey &&
          (selected === instance.id || instances.length === 1)) {
        const canvas = this.renderer.domElement;
        canvas.dataset.modelSource = visual.url;
        canvas.dataset.modelRevision = visual.model_revision || '';
      }
      if(group.userData.modelKey!==modelKey){
        this.modelLoads.drop(group);
        this.poseBindings.delete(group);
        group.userData.modelKey=modelKey;
        if(primitive){
          this.release(group);group.clear();
          const geometry=primitiveGeometry(primitive.geometry);
          const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({color:primitive.color,roughness:0.65,metalness:0}));
          group.add(mesh);group.userData.loadedModel=false;
        } else if(visual){
          this.release(group);group.clear();group.userData.loadedModel=false;
          this.installModel(group,visual);
        }
        else if(group.userData.loadedModel){
          const placeholder=this.proxy(instance.id);
          this.release(group);group.clear();group.add(...placeholder.children.slice());group.userData.loadedModel=false;
        }
      }
      if (!this.simulation && !this.transform.dragging && !this.gesture?.object) {
        group.position.fromArray(instance.translation_m);
        group.rotation.set(instance.roll_rad ?? 0, instance.pitch_rad ?? 0, instance.yaw_rad, "ZYX");
        group.scale.fromArray(instance.scale ?? [1, 1, 1]);
      }
    }
    const object = selected ? this.objects.get(selected) : undefined;
    if (object && !disabled && !this.parts.size) {
      if (this.transform.object !== object) this.transform.attach(object);
    } else this.transform.detach();
    this.transform.enabled = !disabled;
    this.synced=true;
  }
  setWorld(world?:SceneWorld|null, onError?:()=>void) {
    this.worldAssigned=true;
    const key=world?.fingerprint || '';
    if(key===this.worldKey)return;
    this.worldLoad.drop('world');
    this.renderNeeded=true;this.worldKey=key;
    if(this.environment){this.scene.remove(this.environment);this.release(this.environment);this.environment=null;}
    const canvas=this.renderer.domElement;
    delete canvas.dataset.worldLoaded;
    delete canvas.dataset.worldError;
    if(!world?.mesh_url)return;
    const url = world.mesh_url;
    const bytes = worldMesh(url);
    const focus = this.focusAfterLoad();
    this.worldLoad.load('world', bytes, data => {
      // Decode only once this world still owns the result.
      const geometry = new STLLoader().parse(data);
      // Already meters, Z-up, and in the exact Webots world frame.
      const mesh=new T.Mesh(geometry,this.software
        ? new T.MeshLambertMaterial({color:0x858d94,side:T.DoubleSide})
        : new T.MeshStandardMaterial({color:0x858d94,roughness:1,metalness:0,side:T.DoubleSide}));
      this.environment=mesh;this.scene.add(mesh);
      canvas.dataset.worldLoaded=key;
      canvas.dataset.worldBounds=JSON.stringify(new T.Box3().setFromObject(mesh).getSize(new T.Vector3()).toArray());
      focus();
    },()=>{canvas.dataset.worldError='场地加载失败';onError?.();});
  }
  mode(mode: TransformMode, snap: boolean) {
    this.renderNeeded=true;
    if (this.transform.mode !== mode) {
      this.cancelDrag();
      this.transform.axis = null;
    }
    this.transform.setMode(mode);
    this.transform.setSpace(mode === 'scale' ? 'local' : 'world');
    this.transform.showX = true;
    this.transform.showY = true;
    this.transform.showZ = true;
    this.transform.setTranslationSnap(snap ? 0.1 : null);
    this.transform.setRotationSnap(snap ? Math.PI / 12 : null);
    // Native scaleSnap rounds all components independently, including the
    // proportional center handle. Quantize after projecting the active axes.
    this.scaleSnap = snap;
  }
  cancelDrag = () => {
    this.renderNeeded=true;
    this.webotsCancel();
    this.down = null;
    const drag = this.handleDrag;
    if (!drag) return;
    this.handleDrag = undefined;
    drag.object.position.copy(drag.position);
    drag.object.rotation.copy(drag.rotation);
    drag.object.scale.fromArray(drag.scale);
    // reset() alone keeps the handle live until pointer-up, so another
    // pointermove after Escape would start changing the object again.
    this.transform.pointerUp(null);
  };
  reset() {
    this.renderNeeded=true;
    this.camera.position.set(6, -8, 7);
    this.orbit.target.set(0, 0, 0);
    this.orbit.update();
  }
  focus(all = false) {
    this.renderNeeded=true;
    const objects:T.Object3D[] = all || !this.selected || this.selected==='@world'
      ? [...this.objects.values(), ...(this.environment ? [this.environment] : [])]
      : [this.objects.get(this.selected || "")].filter(
          (o): o is T.Group => !!o,
        );
    if (!all && this.parts.size && objects.length===1) {
      const pieces:T.Object3D[]=[];
      objects[0].traverse(child=>{if(child instanceof T.Mesh&&this.parts.has(child.name))pieces.push(child);});
      if(pieces.length)objects.splice(0,1,...pieces);
    }
    if (!objects.length) {
      this.reset();
      return;
    }
    const box = new T.Box3();
    objects.forEach((o) => box.expandByObject(o));
    const center = box.getCenter(new T.Vector3()),
      radius = Math.max(box.getSize(new T.Vector3()).length() / 2, !all && this.parts.size ? .18 : .6);
    const direction = this.camera.position
      .clone()
      .sub(this.orbit.target)
      .normalize();
    this.orbit.target.copy(center);
    this.camera.position
      .copy(center)
      .addScaledVector(
        direction,
        (radius / Math.sin(T.MathUtils.degToRad(this.camera.fov) / 2)) * 1.6,
      );
    this.orbit.update();
  }
  top() {
    this.renderNeeded=true;
    const target = this.orbit.target;
    const distance = this.camera.position.distanceTo(target);
    this.camera.position.set(target.x, target.y - 0.001, target.z + distance);
    this.orbit.update();
  }
  setPartFaults(parts:readonly FaultPart[]) {
    if (this.faults.set(parts)) this.renderNeeded = true;
  }
  private renderScene() {
    this.renderer.render(this.scene,this.camera);
    if (!this.selected || this.colors.preview || this.transform.dragging || this.gesture ||
        (this.simulation && !this.parts.size)) return;
    const owner=this.objects.get(this.selected);
    if (!owner) return;
    // Mesh names are local to a model. Use mesh identity so another instance
    // of that model only occludes the selection and never acquires its outline.
    const selected=new Set<T.Mesh>();
    const meshes:T.Mesh[]=[];
    const excluded:T.Object3D[]=[this.transform.getHelper()];
    for(const group of this.objects.values())group.traverse(node=>{
      if(node instanceof T.Mesh){
        meshes.push(node);
        if(group===owner&&(!this.parts.size||this.parts.has(node.name)))selected.add(node);
      }else if(node instanceof T.Sprite)excluded.push(node);
    });
    if(!selected.size)return;
    if(this.environment)meshes.push(this.environment);
    for(const node of this.scene.children)if(node instanceof T.LineSegments)excluded.push(node);
    this.outline??=createRobotSelectionOutline();
    this.outline.render(this.renderer,this.scene,this.camera,meshes,mesh=>selected.has(mesh),excluded);
  }
  private installModel(group:T.Group,visual:VisualModel){
    const canvas=this.renderer.domElement;
    const task = this.colors.realtime ? motionModel(visual.url, this.software) : sceneModel(visual.url);
    const focus = this.focusAfterLoad();
    this.modelLoads.load(group, task, source => {
      const model=source.clone(true);
      model.traverse(object=>{
        if(object instanceof T.Mesh){
          // Cached geometry stays alive; each instance owns only its display materials.
          object.userData.sharedGeometry=true;
          const clone=(m:T.Material)=>{
            if(!(m instanceof T.MeshStandardMaterial))return m.clone();
            const material=displayMaterial(m,visual);
            return this.colors.realtime?motionMaterial(material,this.software):material;
          };
          object.material=Array.isArray(object.material)?object.material.map(clone):clone(object.material);
        }
      });
      // Exported GLB has a glTF Y-up root. Restore the source Webots Z-up frame,
      // without centering, scaling, or shifting the robot's simulation origin.
      if(visual.up_axis==='Z')model.rotation.x+=Math.PI/2;
      model.updateWorldMatrix(true,true);
      canvas.dataset.modelLocalBounds=JSON.stringify(new T.Box3().setFromObject(model,true).getSize(new T.Vector3()).toArray());
      this.release(group);group.clear();group.add(model);group.userData.loadedModel=true;
      this.faults.apply(group);
      if(this.simulation)this.displayFrame(this.simulation);
      group.updateWorldMatrix(true,true);
      const bounds=new T.Box3().setFromObject(group);
      group.userData.visualBounds=bounds.getSize(new T.Vector3()).toArray();
      canvas.dataset.loadedModels=String([...this.objects.values()].filter(object=>object.userData.loadedModel).length);
      canvas.dataset.modelSource=visual.url;
      canvas.dataset.modelRevision=group.userData.modelRevision || '';
      canvas.dataset.modelKind=visual.source_kind || 'legacy_preview';
      canvas.dataset.modelBounds=JSON.stringify(group.userData.visualBounds);
      focus();
    },()=>{
      canvas.dataset.modelError='模型加载失败';
      this.colors.modelError?.();
    });
  }
  private proxy(id: string) {
    const group = new T.Group();
    group.userData.instanceId = id;
    const body = new T.Mesh(
      new T.BoxGeometry(0.65, 0.5, 0.35),
      new T.MeshStandardMaterial({ color: 0x6585a9, roughness: 0.6 }),
    );
    body.position.z = 0.2;
    group.add(body);
    const turret = new T.Mesh(
      new T.CylinderGeometry(0.13, 0.15, 0.16, 20),
      new T.MeshStandardMaterial({ color: 0x334458 }),
    );
    turret.rotation.x = Math.PI / 2;
    turret.position.z = 0.455;
    group.add(turret);
    const barrel = new T.Mesh(
      new T.BoxGeometry(0.35, 0.055, 0.055),
      new T.MeshStandardMaterial({ color: 0x334458 }),
    );
    barrel.position.set(0.24, 0, 0.48);
    group.add(barrel);
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.font = "28px sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = this.colors.text;
      ctx.fillText(id, 256, 42, 500);
    }
    const texture = new T.CanvasTexture(canvas);
    const label = new T.Sprite(
      new T.SpriteMaterial({ map: texture, depthTest: false }),
    );
    label.position.z = 0.85;
    label.scale.set(1.6, 0.2, 1);
    if (!this.colors.preview) group.add(label);
    else {
      texture.dispose();
      label.material.dispose();
    }
    return group;
  }
  private release(root: T.Object3D) {
    if (root instanceof T.Group) this.faults.clear(root);
    root.traverse((object) => {
      const mesh = object as T.Mesh;
      if (mesh.geometry&&!mesh.userData.sharedGeometry) mesh.geometry.dispose();
      const materials = (object as T.Mesh).material;
      if (materials)
        for (const m of Array.isArray(materials) ? materials : [materials]) {
          const map = (m as T.MeshStandardMaterial).map;
          if(!mesh.userData.sharedGeometry)map?.dispose();
          m.dispose();
        }
    });
  }
  dispose() {
    this.disposed = true;
    this.worldLoad.clear();
    this.modelLoads.clear();
    this.poseBindings.clear();
    this.simulation=undefined;
    if(this.fence)(this.renderer.getContext() as WebGL2RenderingContext).deleteSync(this.fence);
    this.renderer.setAnimationLoop(null);
    this.observer.disconnect();
    const canvas=this.renderer.domElement;
    canvas.removeEventListener('pointerdown',this.menuDown,true);
    canvas.removeEventListener('pointermove',this.menuMove,true);
    canvas.removeEventListener('pointerup',this.menuUp,true);
    canvas.removeEventListener('pointercancel',this.menuCancel,true);
    canvas.removeEventListener('pointerdown',this.webotsDown,true);
    canvas.removeEventListener('pointermove',this.webotsMove,true);
    canvas.removeEventListener('pointerup',this.webotsUp,true);
    canvas.removeEventListener('pointercancel',this.cancelDrag,true);
    canvas.removeEventListener('lostpointercapture',this.cancelDrag,true);
    canvas.removeEventListener('wheel',this.webotsWheel,true);
    window.removeEventListener('blur',this.cancelDrag);
    this.orbit.dispose();
    this.transform.dispose();
    this.outline?.dispose();
    this.faults.set([]);
    this.release(this.scene);
    this.renderer.domElement.removeEventListener(
      "pointerdown",
      this.pointerDown,
    );
    this.renderer.domElement.removeEventListener("pointerup", this.pointerUp);
    this.renderer.domElement.removeEventListener("contextmenu", this.context);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function changedPose(previous:SimulationFrame, frame:SimulationFrame){
  // Compare to the last displayed frame so slow movement accumulates.
  const moved=(a?:number[],b?:number[],limit=.00035)=>
    a?.length!==b?.length || a?.some((value,i)=>Math.abs(value-b![i])>limit);
  return frame.poses.length!==previous.poses.length || frame.poses.some((p,i)=>{
    const last=previous.poses[i];
    return last.id!==p.id || moved(p.base,last.base) || moved(p.head,last.head) || moved(p.q,last.q,.002);
  });
}

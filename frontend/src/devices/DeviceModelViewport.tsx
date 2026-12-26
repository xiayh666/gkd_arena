import {loadGLB} from '../downloads/loadModel';
import {useEffect,useRef,useState} from 'react';
import {Box,CircularProgress,Typography} from '@mui/material';
import * as T from 'three';
import type {GLTF} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {createModelDisplayGround} from '../models/model-display-ground';
const cache=new Map<string,Promise<GLTF>>();
function load(url:string){let pending=cache.get(url);if(!pending){pending=loadGLB(url);cache.set(url,pending);pending.catch(()=>cache.delete(url));}return pending;}
interface Props {url:string;onReady:()=>void;onError:(message:string)=>void}
// A single live renderer supplies both directory frames and the detail/route camera flight.
export default function DeviceModelViewport(props:Props){
 const host=useRef<HTMLDivElement>(null),current=useRef(props);current.current=props;
 const [state,setState]=useState<'loading'|'ready'|'error'>('loading');
 useEffect(()=>{
  const element=host.current;if(!element)return;
  let disposed=false,renderer:T.WebGLRenderer;
  setState('loading');
  try{renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});}catch{setState('error');current.current.onError('无法创建三维视图');return;}
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setClearColor('#fffbff');renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=0.95;
  const canvas=renderer.domElement;canvas.style.cssText='width:100%;height:100%;display:block;touch-action:none';canvas.draggable=false;canvas.dataset.modelSource=props.url;canvas.setAttribute('aria-label','电机三维模型');element.appendChild(canvas);
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(36,1,0.001,100);camera.up.set(0,0,1);
  const controls=new OrbitControls(camera,canvas);controls.enableDamping=false;controls.mouseButtons={LEFT:T.MOUSE.ROTATE,MIDDLE:T.MOUSE.DOLLY,RIGHT:T.MOUSE.PAN};
  const pmrem=new T.PMREMGenerator(renderer),room=new RoomEnvironment(),environment=pmrem.fromScene(room,0.04);room.dispose();scene.environment=environment.texture;scene.environmentIntensity=0.65;
  const key=new T.DirectionalLight(0xfff8f0,2.4);key.position.set(1,-2,3);const rim=new T.DirectionalLight(0xe4eaff,1.8);rim.position.set(-2,1,2);scene.add(key,rim,new T.HemisphereLight(0xffffff,0x53505a,0.55));
  let root:T.Group|undefined,ground:ReturnType<typeof createModelDisplayGround>|undefined,box:T.Box3|undefined,defaultPosition:T.Vector3|undefined,defaultTarget:T.Vector3|undefined;
  const draw=()=>{
   if(disposed||!box)return;
   renderer.render(scene,camera);
   const w=element.clientWidth,h=element.clientHeight;let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
   for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
    const p=new T.Vector3(x,y,z).project(camera),px=(p.x+1)*w/2,py=(1-p.y)*h/2;left=Math.min(left,px);right=Math.max(right,px);top=Math.min(top,py);bottom=Math.max(bottom,py);
   }
   canvas.dataset.silhouette=JSON.stringify({left,top,right,bottom});canvas.dataset.cameraPosition=JSON.stringify(camera.position.toArray());
  };
  const resize=()=>{if(!element.clientWidth||!element.clientHeight)return;renderer.setSize(element.clientWidth,element.clientHeight,false);camera.aspect=element.clientWidth/element.clientHeight;camera.updateProjectionMatrix();draw();};
  const observer=new ResizeObserver(resize);observer.observe(element);controls.addEventListener('change',draw);
  const flight=(event:Event)=>{
   if(!defaultPosition||!defaultTarget)return;event.preventDefault();
   const request=(event as CustomEvent<{forward:boolean;prepare:()=>void;update?:(t:number)=>void;finish?:()=>void}>).detail;
   const target=defaultTarget.clone(),fromTarget=controls.target.clone(),fromOffset=camera.position.clone().sub(fromTarget),toOffset=defaultPosition.clone().sub(target);
   if(request.forward)toOffset.multiplyScalar(1.14);
   const direction=fromOffset.clone().normalize(),turn=new T.Quaternion().setFromUnitVectors(direction,toOffset.clone().normalize()),rotation=new T.Quaternion();
   const apply=(t:number)=>{controls.target.lerpVectors(fromTarget,target,t);camera.position.copy(direction).applyQuaternion(rotation.identity().slerp(turn,t)).multiplyScalar(T.MathUtils.lerp(fromOffset.length(),toOffset.length(),t)).add(controls.target);controls.update();draw();};
   if(!request.forward){apply(1);request.prepare();}
   apply(0);controls.enabled=false;request.update=apply;let finished=false;
   request.finish=()=>{if(finished)return;finished=true;apply(1);controls.enabled=true;};
  };
  canvas.addEventListener('robot-camera-flight',flight);
  void load(props.url).then(gltf=>{
   if(disposed)return;root=gltf.scene.clone(true);
   // Clone authored part materials; retain the CAD presentation's black shell / exposed-metal split.
   root.traverse(object=>{if(object instanceof T.Mesh){object.material=Array.isArray(object.material)?object.material.map(material=>material.clone()):object.material.clone();}});
   scene.add(root);box=new T.Box3().setFromObject(root);const center=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3()),diameter=size.length();
   controls.minDistance=diameter*.6;controls.maxDistance=diameter*8;controls.maxPolarAngle=Math.PI/2-.01;controls.target.copy(center);
   camera.position.copy(center).add(new T.Vector3(1.1,-1.4,.9).normalize().multiplyScalar(diameter*1.65));defaultPosition=camera.position.clone();defaultTarget=center.clone();
   ground=createModelDisplayGround(scene,box.min.z,diameter);
   controls.update();resize();draw();canvas.dataset.ready='true';setState('ready');current.current.onReady();
  }).catch(()=>{if(!disposed){setState('error');current.current.onError('三维模型加载失败，请重试');}});
  return()=>{disposed=true;observer.disconnect();controls.dispose();canvas.removeEventListener('robot-camera-flight',flight);root?.traverse(object=>{if(object instanceof T.Mesh){for(const material of Array.isArray(object.material)?object.material:[object.material])material.dispose();}});ground?.dispose();environment.dispose();pmrem.dispose();renderer.dispose();canvas.remove();};
 },[props.url]);
 return <Box ref={host} onDragStartCapture={event=>event.preventDefault()} sx={{height:'100%',width:'100%',position:'relative',overflow:'hidden',bgcolor:'background.default',userSelect:'none'}}>
  {state==='loading'&&<CircularProgress aria-label="加载电机模型" size={28} sx={{position:'absolute',top:'50%',left:'50%'}}/>}
  {state==='error'&&<Typography color="text.secondary" sx={{position:'absolute',top:'50%',width:'100%',textAlign:'center'}}>模型暂不可用</Typography>}
 </Box>;
}

import {softwareGraphics} from '../models/graphics';
import {displayMaterial} from "../robots/robot-materials";
import {armPoints} from './heavy-arm-drag';
import {headPose,seat} from './heavy-head';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Box,IconButton,Tooltip,Typography} from '@mui/material';
import {Scan} from 'lucide-react';
import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {baseOrigin} from './paired-arm';
import type {Pose} from './arm-se3';

export type ArmViewProps={
 onAvailability?:(value:'loading'|'ready'|'unavailable')=>void;
 realtime?:boolean;referenceOnly?:boolean;children?:React.ReactNode;attached?:boolean;paired?:number[][];side:number;actual:number[][];solution:number[];goal:Pose;mode:'translate'|'rotate';disabled:boolean;onMove:(pose:Pose)=>void};

type Props = ArmViewProps & {
 load: (accept:(model:T.Group)=>void, reject:()=>void)=>()=>void;
};
function joints(root:T.Object3D,side:number){
 return ['base','shoulder','elbow','wrist'].map(k=>root.getObjectByName('arm_'+(side?'right':'left')+'_'+k)!);
}
function setAngles(nodes:T.Object3D[],q:number[]){
 nodes[0].rotation.z=q[0];
 nodes[1].rotation.x=-q[1];
 nodes[2].rotation.x=q[2];
 nodes[3].rotation.x=-q[3];
}
export default function ArmView(props:Props){
 const {load} = props;
 const host=useRef<HTMLDivElement>(null),latest=useRef(props),sync=useRef<()=>void>(()=>{});
 latest.current=props;
 const [error,setError]=useState(false),[planar,setPlanar]=useState(false);
 const fit=useRef<()=>void>(()=>{});
 useEffect(()=>{
  const el=host.current!;
  let disposed=false,frame=0,ready=false;
  const unavailable=()=>{
   if(disposed)return;
   setError(true);latest.current.onAvailability?.('unavailable');
  };
  setPlanar(false);
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(39,1,.01,50);
  scene.background=new T.Color(0xf2f1f7);
  let renderer:T.WebGLRenderer;
  try{renderer=new T.WebGLRenderer({antialias:!props.realtime});}catch{setPlanar(true);latest.current.onAvailability?.('unavailable');return;}
  renderer.setPixelRatio(Math.min(devicePixelRatio,props.realtime&&softwareGraphics(renderer) ? .85 : 1.5));
  const canvas=renderer.domElement;canvas.setAttribute('aria-label','机械臂三维示教');
  canvas.style.cssText='display:block;width:100%;height:100%;touch-action:none';
  el.appendChild(canvas);
  function draw(){
   if(!disposed&&!frame)frame=requestAnimationFrame(()=>{
    frame=0;renderer.render(scene,camera);
    if(!ready&&canvas.dataset.ready==='true'&&el.clientWidth&&el.clientHeight){
     ready=true;latest.current.onAvailability?.('ready');
    }
   });
  }
  let side=props.side;
  const base=baseOrigin;
  const origin=base(side);
  camera.up.set(0,0,1);
  camera.position.set(side?1.39:-1.39,.76,1.04);
  const orbit=new OrbitControls(camera,canvas);
  orbit.target.copy(origin).add(new T.Vector3(0,0,.045));
  fit.current=()=>{
   camera.position.set(side?1.39:-1.39,.76,1.04);
   orbit.target.copy(origin).add(new T.Vector3(0,0,.045));
   orbit.update();draw();
  };
  orbit.minDistance=.25;orbit.maxDistance=4;orbit.update();orbit.addEventListener('change',draw);
  const observer=new ResizeObserver(()=>{
   if(!el.clientWidth||!el.clientHeight)return;
   camera.aspect=el.clientWidth/el.clientHeight;camera.updateProjectionMatrix();
   renderer.setSize(el.clientWidth,el.clientHeight,false);draw();
  });
  observer.observe(el);
  const light=new T.DirectionalLight(0xffffff,2.6);light.position.set(-2,3,5);
  const grid=new T.GridHelper(4,40,0xb8b4c9,0xd9d6e2);grid.rotation.x=Math.PI/2;
  const rim=new T.DirectionalLight(0xe4eaff,3.4);
  rim.position.set(2,-2,2);
  scene.add(grid,light,rim,new T.HemisphereLight(0xffffff,0xd1cce4,2.3));
  const goal=new T.Object3D();scene.add(goal);
  const tool=new TransformControls(camera,canvas);
  tool.setSize(props.referenceOnly ? .59 : .75);tool.attach(goal);scene.add(tool.getHelper());
  tool.addEventListener('dragging-changed',e=>{orbit.enabled=!e.value;});
  tool.addEventListener('change',draw);
  // Ending a drag without reset avoids publishing an objectChange for
  // the previous run. Sync below always restores the current goal.
  const endDrag=()=>{if(tool.dragging)tool.pointerUp(null);};
  canvas.addEventListener('pointercancel',endDrag);
  canvas.addEventListener('webglcontextlost',unavailable);
  tool.addEventListener('objectChange',()=>{
   if(!latest.current.disabled)latest.current.onMove({p:goal.position.clone().sub(origin),r:goal.quaternion.clone()});
  });
  const materials=new Set<T.MeshStandardMaterial>();
  const ghost=new T.MeshBasicMaterial({color:0x00a4aa,opacity:.25,transparent:true,depthWrite:false});
  const reference=ghost.clone();reference.color.setHex(0xd68b26);
  const marker=new T.Mesh(new T.SphereGeometry(.014),new T.MeshBasicMaterial({color:0xffab32,depthTest:false}));
  marker.renderOrder=20;goal.add(marker);
  let head:T.Object3D|undefined,datum:T.Object3D|undefined,targetHead:T.Object3D|undefined;
  let live:T.Object3D[][]=[],previews:T.Object3D[][]=[],key='';
  sync.current=()=>{
   const {attached,actual,solution,paired,goal:g,disabled,mode}=latest.current;
   if(side!==latest.current.side){
    side=latest.current.side;
    origin.copy(base(side));
    camera.position.x=-camera.position.x;
    orbit.target.copy(origin).add(new T.Vector3(0,0,.045));orbit.update();
    key='';
   }
   if(disabled&&props.referenceOnly)endDrag();
   tool.enabled=!disabled;
   tool.getHelper().visible=!disabled || !props.referenceOnly;
   if(tool.mode!==mode)tool.setMode(mode);
   if(!tool.dragging){goal.position.copy(g.p).add(origin);goal.quaternion.copy(g.r);}
   const next=JSON.stringify([attached,paired,actual.flat().map(v=>Math.round(v*1000)),solution.map(v=>Math.round(v*1000)),g.p.toArray().map(v=>Math.round(v*10000)),g.r.toArray().map(v=>Math.round(v*1000)),mode,disabled]);
   if(next===key)return;
   key=next;
   if(head&&datum&&targetHead){
    head.visible=datum.visible=!!attached;
    targetHead.visible=!!attached&&!!paired;
    if(attached){
     const pose=headPose(actual);
     head.position.copy(pose.p);head.quaternion.copy(pose.r);
     if(paired){
      const end=headPose(paired);
      targetHead.position.copy(end.p);targetHead.quaternion.copy(end.r);
     }
    }
   }
   live.forEach((nodes,i)=>setAngles(nodes,actual[i]));
   previews.forEach((nodes,i)=>{
    nodes[0].visible=false;
    live[i][0].traverse(n=>{if(n instanceof T.Mesh && n.material instanceof T.MeshStandardMaterial){
     n.material.emissive.set(i===side?0x443078:0);
     n.material.emissiveIntensity=.3;
    }});
   });
   previews.forEach((preview,i)=>{
    const target=paired?.[i]??(i===side?solution:null);
    if(!target)return;
    setAngles(preview,target);
    preview[0].visible=target.some((x,j)=>Math.abs(x-actual[i][j])>.003);
   });
   draw();
  };
  setError(false);
  const cancel=load(src=>{
   const robot=src.clone(true);robot.rotation.x+=Math.PI/2;

   live=[joints(robot,0),joints(robot,1)];
   if(live.flat().some(n=>!n)){live=[];unavailable();return;}
   robot.traverse(n=>{
    if(n instanceof T.Mesh && n.material instanceof T.MeshStandardMaterial){
     const material=displayMaterial(n.material,{source_kind:'webots_proto'});
     // Keep the CAD links legible without an environment map.
     material.metalness=Math.min(material.metalness,.3);
     material.roughness=.48;
     if(material.color.getHSL({h:0,s:0,l:0}).l < .025)material.color.lerp(new T.Color(0x676472),.4);
     n.material=material;
     materials.add(material);
    }
   });
   if(props.referenceOnly)live[1][0].visible=false;
   head=robot.getObjectByName('detached_head');
   if(head){
    datum=head.clone(true);
    datum.position.copy(seat);datum.quaternion.identity();
    targetHead=datum.clone(true);
    datum.traverse(n=>{if(n instanceof T.Mesh)n.material=reference;});
    targetHead.traverse(n=>{if(n instanceof T.Mesh)n.material=ghost;});
    head.parent!.add(datum,targetHead);
   }
   previews=live.map(([root],i)=>{
    const copy=root.clone(true);
    copy.traverse(n=>{if(n instanceof T.Mesh)n.material=ghost;});
    root.parent!.add(copy);
    return joints(copy,i);
   });
   scene.add(robot);key='';sync.current();canvas.dataset.ready='true';
  },unavailable);
  sync.current();
  return ()=>{
   disposed=true;cancel();observer.disconnect();cancelAnimationFrame(frame);orbit.dispose();tool.dispose();
   canvas.removeEventListener('pointercancel',endDrag);
   canvas.removeEventListener('webglcontextlost',unavailable);
   latest.current.onAvailability?.('loading');
   materials.forEach(m=>m.dispose());
   ghost.dispose();reference.dispose();grid.dispose();marker.geometry.dispose();marker.material.dispose();
   renderer.dispose();canvas.remove();
  };
 },[props.realtime, props.referenceOnly, load]);
 useLayoutEffect(()=>sync.current());
 return <Box ref={host} sx={{position:'relative',width:'100%',height:'100%',minHeight:200,overflow:'hidden',borderRadius:props.referenceOnly?'8px':1}}>
  {planar?<ArmDiagram {...props}/>:<Tooltip title="复位视角"><IconButton size="small" aria-label="复位视角" onClick={()=>fit.current()}
    sx={{position:'absolute',right:10,top:10,zIndex:1,bgcolor:'background.paper',borderRadius:'8px',
      border:1,borderColor:'divider','&:hover':{bgcolor:'primary.light'}}}><Scan size={18}/></IconButton></Tooltip>}
  {error&&<Typography role="alert">三维模型加载失败</Typography>}
 </Box>;
}

function ArmDiagram({actual,solution,side,goal}:Props) {
 const path=(angles:number[],stroke:string,preview:boolean)=>{
  const points=armPoints(angles).map(([y,z])=>[y*400,-z*400]);
   return <g opacity={preview ? .65 : 1}>
   <polyline points={points.map(p=>p.join(',')).join(' ')} stroke={stroke} fill="none"
     strokeWidth="11" strokeLinecap="round" strokeLinejoin="round"/>
   {points.map(([x,y],i)=><circle key={i} cx={x} cy={y} r="7" stroke={stroke} strokeWidth="4" fill="white"/>)}
  </g>;
 };
 return <Box sx={{height:'100%',bgcolor:'#f2f1f7'}}>
  <svg width="100%" height="100%" viewBox="-320 -330 640 660" aria-label="机械臂侧视图">
   {Array.from({length:15},(_,i)=>(i-7)*40).map(p=><path key={p} d={'M-300 '+p+'h600M'+p+' -300v600'} stroke="#ddd9e4"/>)}
   {path(actual[side],'#514867',false)}
   {path(solution,'#00a4aa',true)}
   <circle cx={goal.p.y*400} cy={-(goal.p.z-.10215)*400} r="6" fill="#ffab32"/>
   <text textAnchor="middle" y="248" fontSize="15" fill="#544e60">侧视图 · 可在右侧输入目标或微调关节</text>
  </svg>
 </Box>;
}

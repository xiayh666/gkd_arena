import {displayMaterial} from "./robot-materials";
import {headPose,seat} from './heavy-head';
import {useEffect,useRef,useState} from 'react';
import {Box,Typography} from '@mui/material';
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {baseOrigin} from './paired-arm';
import type {Pose} from './arm-se3';

type Props={attached?:boolean;paired?:number[][];side:number;actual:number[][];solution:number[];goal:Pose;mode:'translate'|'rotate';disabled:boolean;onMove:(pose:Pose)=>void};
let model:Promise<T.Group>|undefined;
function source(){
 return model??=new GLTFLoader().loadAsync('/assets/robots/heavy-teaching-1.0.7.glb')
  .catch(()=>new GLTFLoader().loadAsync('/assets/robots/heavy-1.0.7.glb')).then(g=>g.scene);
}
function joints(root:T.Object3D,side:number){
 return ['base','shoulder','elbow','wrist'].map(k=>root.getObjectByName('arm_'+(side?'right':'left')+'_'+k)!);
}
function setAngles(nodes:T.Object3D[],q:number[]){
 nodes[0].rotation.z=q[0];
 nodes[1].rotation.x=-q[1];
 nodes[2].rotation.x=q[2];
 nodes[3].rotation.x=-q[3];
}
export default function ArmPoseScene(props:Props){
 const host=useRef<HTMLDivElement>(null),latest=useRef(props),sync=useRef<()=>void>(()=>{});
 latest.current=props;
 const [error,setError]=useState(false);
 useEffect(()=>{
  const el=host.current!;
  let disposed=false,frame=0;
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(39,1,.01,50);
  scene.background=new T.Color(0xf2f1f7);
  const renderer=new T.WebGLRenderer({antialias:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  const canvas=renderer.domElement;canvas.setAttribute('aria-label','机械臂三维示教');
  canvas.style.cssText='display:block;width:100%;height:100%;touch-action:none';
  el.appendChild(canvas);
  function draw(){
   if(!disposed&&!frame)frame=requestAnimationFrame(()=>{frame=0;renderer.render(scene,camera);});
  }
  let side=props.side;
  const base=baseOrigin;
  const origin=base(side);
  camera.up.set(0,0,1);
  camera.position.set(side?1.39:-1.39,.76,1.04);
  const orbit=new OrbitControls(camera,canvas);
  orbit.target.copy(origin).add(new T.Vector3(0,0,.045));
  orbit.minDistance=.25;orbit.maxDistance=4;orbit.update();orbit.addEventListener('change',draw);
  const observer=new ResizeObserver(()=>{
   if(!el.clientWidth||!el.clientHeight)return;
   camera.aspect=el.clientWidth/el.clientHeight;camera.updateProjectionMatrix();
   renderer.setSize(el.clientWidth,el.clientHeight,false);draw();
  });
  observer.observe(el);
  const light=new T.DirectionalLight(0xffffff,2.6);light.position.set(-2,3,5);
  const grid=new T.GridHelper(4,40,0xb8b4c9,0xd9d6e2);grid.rotation.x=Math.PI/2;
  scene.add(grid,light,new T.HemisphereLight(0xffffff,0xd1cce4,2.3));
  const goal=new T.Object3D();scene.add(goal);
  const tool=new TransformControls(camera,canvas);
  tool.setSize(.75);tool.attach(goal);scene.add(tool.getHelper());
  tool.addEventListener('dragging-changed',e=>{orbit.enabled=!e.value;});
  tool.addEventListener('change',draw);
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
   tool.enabled=!disabled;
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
     n.material.emissive.set(i===side?0x392a68:0);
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
  source().then(src=>{
   if(disposed)return;
   const robot=src.clone(true);robot.rotation.x+=Math.PI/2;

   live=[joints(robot,0),joints(robot,1)];
   if(live.flat().some(n=>!n))throw Error('missing joint');
   robot.traverse(n=>{
    if(n instanceof T.Mesh && n.material instanceof T.MeshStandardMaterial){
     const material=displayMaterial(n.material,{source_kind:'webots_proto'});
     n.material=material;
     materials.add(material);
    }
   });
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
  }).catch(()=>{if(!disposed)setError(true);});
  sync.current();
  return ()=>{
   disposed=true;observer.disconnect();cancelAnimationFrame(frame);orbit.dispose();tool.dispose();
   materials.forEach(m=>m.dispose());
   ghost.dispose();reference.dispose();grid.dispose();marker.geometry.dispose();marker.material.dispose();
   renderer.dispose();canvas.remove();
  };
 },[]);
 useEffect(()=>sync.current());
 return <Box ref={host} sx={{position:'relative',width:'100%',height:'100%',minHeight:200,overflow:'hidden',borderRadius:1}}>
  {error&&<Typography role="alert">三维模型加载失败</Typography>}
 </Box>;
}

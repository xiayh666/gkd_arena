import {useEffect,useRef} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import type {NavigationSnapshot} from './navigation-view';
export default function NavigationCloud({snapshot,identity}:{snapshot:NavigationSnapshot|null;identity:string}){
 const host=useRef<HTMLDivElement>(null),update=useRef<(s:NavigationSnapshot|null)=>void>(()=>{});
 useEffect(()=>{
  if(!host.current)return;
  const element=host.current,scene=new THREE.Scene();scene.background=new THREE.Color('#f4f5f8');
  const camera=new THREE.PerspectiveCamera(45,1,.01,1000);camera.up.set(0,0,1);camera.position.set(6,-7,6);
  let renderer:THREE.WebGLRenderer;
  try{renderer=new THREE.WebGLRenderer({antialias:true});}catch{element.textContent='无法创建三维视图';return;}
  renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));element.appendChild(renderer.domElement);
  renderer.domElement.draggable=false;renderer.domElement.addEventListener('dragstart',e=>e.preventDefault());
  const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;
  const reference=new THREE.GridHelper(20,20,0xb7bdc9,0xe0e3eb);reference.rotateX(Math.PI/2);scene.add(reference);
  const cloud=new THREE.Points(new THREE.BufferGeometry(),new THREE.PointsMaterial({size:3,sizeAttenuation:false,color:0x303946}));scene.add(cloud);
  const path=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0x7256b8}));scene.add(path);
  const pose=new THREE.AxesHelper(.35);scene.add(pose);pose.visible=false;
  let fitted=false,frame=0;
  update.current=s=>{
   const points=s?.state==='tracking'?s.pointcloud:[],trail=s?.state==='tracking'?s.trajectory:[];
   cloud.geometry.dispose();cloud.geometry=new THREE.BufferGeometry();cloud.geometry.setAttribute('position',new THREE.Float32BufferAttribute(points.flat(),3));
   path.geometry.dispose();path.geometry=new THREE.BufferGeometry();path.geometry.setAttribute('position',new THREE.Float32BufferAttribute(trail.flat(),3));
   pose.visible=!!(s?.state==='tracking'&&s.position_m&&s.orientation_xyzw);
   if(pose.visible&&s?.position_m&&s.orientation_xyzw){pose.position.fromArray(s.position_m);pose.quaternion.fromArray(s.orientation_xyzw);}
   if(!fitted&&points.length){const bounds=new THREE.Box3().setFromBufferAttribute(cloud.geometry.getAttribute('position')as THREE.BufferAttribute);const center=bounds.getCenter(new THREE.Vector3()),distance=Math.max(3,bounds.getSize(new THREE.Vector3()).length());controls.target.copy(center);camera.position.copy(center).add(new THREE.Vector3(.7,-.8,.7).multiplyScalar(distance));fitted=true;}
  };
  const resize=new ResizeObserver(()=>{const width=element.clientWidth,height=element.clientHeight;if(width&&height){renderer.setSize(width,height);camera.aspect=width/height;camera.updateProjectionMatrix();}});resize.observe(element);
  const animate=()=>{frame=requestAnimationFrame(animate);if(element.clientWidth&&element.clientHeight){controls.update();renderer.render(scene,camera);}};animate();
  return()=>{update.current=()=>{};cancelAnimationFrame(frame);resize.disconnect();controls.dispose();cloud.geometry.dispose();cloud.material.dispose();path.geometry.dispose();path.material.dispose();reference.geometry.dispose();(reference.material as THREE.Material).dispose();pose.geometry.dispose();(pose.material as THREE.Material).dispose();renderer.dispose();renderer.domElement.remove();};
 },[identity]);
 useEffect(()=>{update.current(snapshot);},[snapshot,identity]);
 return <div ref={host} aria-label="LIO点云与轨迹" style={{width:'100%',height:'100%',overflow:'hidden'}}/>;
}

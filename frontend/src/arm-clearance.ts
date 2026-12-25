import {Box3,Matrix4,Vector3} from 'three';
import {OBB} from 'three/addons/math/OBB.js';
import {teachingTarget} from './arm-se3';
import model from './heavy-clearance.json';
import fold from './heavy-fold.json';

function boxes(rows:number[][]){
 const parts=rows.map(row=>{
  const local=new Box3(new Vector3().fromArray(row),new Vector3().fromArray(row,3)).expandByScalar(.0015);
  return {local,world:local.clone(),obb:new OBB().fromBox3(local)};
 });
 const bounds=new Box3();
 for(const b of parts)bounds.union(b.world);
 return {parts,bounds};
}
type Body=ReturnType<typeof boxes>;
const fixed=boxes(model.fixed);
function arm(side:number){
 const frame=new Matrix4(),rotate=new Matrix4();
 const links=model.arms[side].map(link=>boxes(link.boxes));
 const offsets=model.arms[side].map(link=>new Matrix4().makeTranslation(...link.offset as [number,number,number]));
 return (q:number[])=>{
  frame.identity();
  for(let i=0;i<4;i++){
   frame.multiply(offsets[i]);
   frame.multiply(i===0?rotate.makeRotationZ(q[i]):rotate.makeRotationX(i===2?q[i]:-q[i]));
   const body=links[i];
   body.bounds.makeEmpty();
   for(const b of body.parts){
    b.world.copy(b.local).applyMatrix4(frame);
    b.local.getCenter(b.obb.center).applyMatrix4(frame);
    b.obb.rotation.setFromMatrix4(frame);
    body.bounds.union(b.world);
   }
  }
  return links;
 };
}
// Only omit the individual part pairs nested at the STEP reference pose.
const home=model.arms.map((_,side)=>arm(side)([0,0,0,0]));
function hits(a:Body,b:Body,referenceA?:Body,referenceB?:Body){
 if(!a.bounds.intersectsBox(b.bounds))return false;
 for(const x of a.parts){
  if(!x.world.intersectsBox(b.bounds))continue;
  for(const y of b.parts){
   if(!x.world.intersectsBox(y.world)||!x.obb.intersectsOBB(y.obb))continue;
   if(referenceA&&referenceB&&referenceA.parts[a.parts.indexOf(x)].world.intersectsBox(
    referenceB.parts[b.parts.indexOf(y)].world))continue;
   return true;
  }
 }
 return false;
}
// Gravity settles the wrist at +38 degrees. The padded boxes overlap there.
// Bound maximum vertex travel by radius * angular change from a measured
// triangle clearance. Base yaw is shared. Retain 0.25 mm for numerical error.
function wristClear(side:number,q:number[]){
 const {forearm,radius,samples}=fold[side];
 if(q[3]<.63 || q[2]>.35)return false;
 return samples.some(([angle,tilt,upper,gap])=>
  upper*Math.abs(q[1])+forearm*Math.abs(q[2]-angle)+radius*Math.abs(q[3]-tilt)+.00025<gap);
}
export function obstacles(side:number,other:number[]){
 const opposite=arm(1-side)(other),moving=arm(side);
 return (q:number[])=>{
  const links=moving(q);
  for(const [i,link] of links.entries()){
   if(i>0&&hits(link,fixed))return '底盘或车轮';
   for(let j=0;j<i-1;j++){
    if(i===3&&j<=1&&wristClear(side,q))continue;
    const folded=j===0&&Math.abs(q[1])<.12&&Math.abs(q[2])<.1&&(i===2||Math.abs(q[3])<.12);
    if(hits(link,links[j],folded?home[side][i]:undefined,home[side][j]))return '本臂连杆';
   }
   if(opposite.some(b=>hits(link,b)))return '另一臂';
  }
  return '';
 };
}

export function distance(a:number[],b:number[]){
 return Math.max(...a.map((x,i)=>Math.abs(x-b[i])));
}
export function segment(a:number[],b:number[],check:(q:number[])=>string){
 const steps=Math.max(1,Math.ceil(distance(a,b)/.01));
 for(let i=0;i<=steps;i++){
  const hit=check(a.map((v,j)=>v+(b[j]-v)*i/steps));
  if(hit)return hit;
 }
 return '';
}

export function route(start:number[],goal:number[],side:number,other:number[]){
 goal=teachingTarget(goal,side);
 const check=obstacles(side,other);
 const hit=check(start)||check(goal)||segment(start,goal,check);
 if(!hit)return {path:[goal],hit};
 // Try unfolding first, straightening the base or bringing the wrist up.
 // Budget work to avoid blocking the operator lease heartbeat on long searches.
 if(!check(start)&&!check(goal)){
  const mid=start.map((v,i)=>(v+goal[i])/2);
  let budget=900;
  for(const waypoint of [
   [mid[0],mid[1],Math.max(start[2],goal[2],mid[2]+.4),mid[3]],
   [0,mid[1],mid[2],mid[3]],
   [mid[0],mid[1],mid[2],-.8],
   [0,.6,1.4,0]
  ]){
   const via=teachingTarget(waypoint,side);
   if(check(via))continue;
   budget-=(distance(start,via)+distance(via,goal))/.01;
   if(budget<0)break;
   if(!segment(start,via,check)&&!segment(via,goal,check))return {path:[via,goal],hit:''};
  }
 }
 return {path:[],hit};
}

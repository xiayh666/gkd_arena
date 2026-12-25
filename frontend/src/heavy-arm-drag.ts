import {limits} from './heavy-limits';

export type Point = [number, number];
export type Handle = 'base' | 'tip' | 'space' | 0 | 1 | 2;
export type DragInput = {side:number; expires:number} & (
  {kind:'joint'; slot:number; rate:number} | {kind:'pose'; angles:number[]}
);

export const distance = (a:Point,b:Point) => Math.hypot(a[0]-b[0],a[1]-b[1]);
export const bearing = (p:Point,o:Point) => Math.atan2(p[1]-o[1],p[0]-o[0]);
export const wrap = (angle:number) => Math.atan2(Math.sin(angle),Math.cos(angle));

export function segmentDistance(p:Point,a:Point,b:Point){
  const dx=b[0]-a[0],dy=b[1]-a[1];
  const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));
  return distance(p,[a[0]+t*dx,a[1]+t*dy]);
}

// Use the nearest centre line, not SVG paint order, for overlapping touch areas.
export function pickHandle(p:Point,nodes:Point[],base:Point,tip:Point):Handle{
  if(distance(p,tip)<=15)return 'tip';
  if(distance(p,base)<=15)return 'base';
  let best:Handle='space',radius=12;
  for(const i of [0,1,2] as const){
    const d=segmentDistance(p,nodes[i],nodes[i+1]);
    if(d<radius){best=i;radius=d;}
  }
  return best;
}

// Keep the badges clear of short links even when the arm folds back on itself.
export function badge(nodes:Point[],index:0|3,other?:Point):Point{
  const o=nodes[index],angle=index===0?Math.PI/2:bearing(o,nodes[2]);
  let best=o,score=-Infinity;
  for(let i=0;i<24;i++){
    const a=angle+i*Math.PI/12;
    const p:Point=[o[0]+26*Math.cos(a),o[1]+26*Math.sin(a)];
    const clearance=Math.min(p[0],320-p[0],p[1],200-p[1],other?distance(p,other)-15:Infinity,
      ...nodes.slice(1).map((n,j)=>segmentDistance(p,nodes[j],n)));
    const quality=Math.min(18,clearance)+Math.cos(a-angle);
    if(quality>score){score=quality;best=p;}
  }
  return best;
}

export function jointDrag(side:number,slot:number,error:number,expires:number):DragInput{
  const rate=Math.abs(error)<.008?0:Math.max(-1,Math.min(1,error/.14));
  return {kind:'joint',side,slot:side*4+slot,rate,expires};
}

// Side projection in metres relative to the shoulder, positive forward and up.
export function armPoints([,shoulder,elbow,wrist]:number[]){
 const points:Point[]=[[0,0]];
 const add=(x:number,z:number,a:number)=>{
  const [px,pz]=points[points.length-1];
  points.push([px+x*Math.cos(a)-z*Math.sin(a),pz+x*Math.sin(a)+z*Math.cos(a)]);
 };
 add(-.28868,0,-shoulder);
 add(.323338112,.071568276,elbow-shoulder);
 add(.109976728,.002262567,elbow-shoulder-wrist);
 return points;
}

export function grabFraction(nodes:Point[],i:number,p:Point){
 const [x,y]=nodes[i],dx=nodes[i+1][0]-x,dy=nodes[i+1][1]-y;
 return Math.min(1,Math.max(0,((p[0]-x)*dx+(p[1]-y)*dy)/(dx*dx+dy*dy||1)));
}

export function grabPoint(nodes:Point[],i:number,f:number):Point{
 const [x,y]=nodes[i];
 return [x+f*(nodes[i+1][0]-x),y+f*(nodes[i+1][1]-y)];
}

// Damped least squares for the point under the pointer. Only upstream
// joints participate. Keep the closest reachable result near travel stops.
export function solveGrab(initial:number[],link:number,f:number,target:Point,side=0){
 const ranges=limits(side);
 const q=initial.map((x,i)=>Math.max(ranges[i][0],Math.min(x,ranges[i][1])));
 // The upper arm has one degree of freedom. Project onto its upper arc
 // directly, including the straight-across target where the Jacobian stalls.
 if(link===0){
  if(f>0&&Math.hypot(...target)>.0001){
   q[1]=Math.max(ranges[1][0],Math.min(ranges[1][1],Math.atan2(Math.max(0,target[1]),-target[0])));
  }
  return q;
 }
 let best=q.slice(),residual=Infinity;
 for(let step=0;step<40;step++){
  const nodes=armPoints(q),p=grabPoint(nodes,link,f);
  const error=distance(p,target);
  if(error<residual){best=q.slice();residual=error;}
  if(error<.00025)break;
  const jac=nodes.slice(0,link+1).map(([x,y],i)=>{
   const sign=i===1?1:-1;
   return [sign*(y-p[1]),sign*(p[0]-x)];
  });
  let a=.0004,b=0,c=.0004;
  for(const [x,y] of jac){a+=x*x;b+=x*y;c+=y*y;}
  const dx=target[0]-p[0],dy=target[1]-p[1],det=a*c-b*b;
  const u=(c*dx-b*dy)/det,v=(a*dy-b*dx)/det;
  const delta=jac.map(([x,y])=>x*u+y*v);
  const scale=Math.max(1,...delta.map(x=>Math.abs(x)/.14));
  delta.forEach((d,j)=>{
   const [lo,hi]=ranges[j+1];
   q[j+1]=Math.max(lo,Math.min(hi,q[j+1]+d/scale));
  });
 }
 return best;
}

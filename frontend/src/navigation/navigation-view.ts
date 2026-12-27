import type {MppiConfig} from './navigation-tuning';
export interface NavigationGrid {resolution:number;origin:[number,number];width:number;height:number;data:number[]}
export interface NavigationSnapshot {
 planner_ready?:boolean;planner_error?:string|null;localization_ready?:boolean;returns?:number;
 schema_version:number;state:string;generation:number[]|null;sequence:number|null;time_ns:number|null;
 position_m:[number,number,number]|null;orientation_xyzw:[number,number,number,number]|null;
 resets?:number;source_epoch?:number;denoise?:NavigationDenoise|null;
 current_obstacle_grid?:NavigationGrid|null;support_grid?:NavigationGrid|null;planning?:LocalPlanning|null;
 grid:NavigationGrid|null;pointcloud:[number,number,number][];trajectory:[number,number,number][];
}
export interface LocalPlanning {
 controller?:'mppi'|'astar';
 inflation_cost_grid?:NavigationGrid|null;
 route_chart?:{route:[number,number][];half_width:number;quads:[number,number][][]}|null;
 path_source?:'route'|'astar'|'astar_cached'|null;fallback_reason?:string|null;fallback_state?:string|null;
 config?:MppiConfig|null;config_revision?:number|null;
 control_link?:{state:string;transport:string;reason:string|null;command_enabled:boolean;control_source?:string;robot_state?:string}|null;
 state:string;reason?:string|null;mission_id?:string|null;generation?:number[]|null;source_epoch?:number|null;resets?:number|null;sequence?:number|null;time_ns?:number|null;
 route:[number,number][];goal?:[number,number]|null;local_goal?:[number,number]|null;effective_goal?:[number,number]|null;
 local_path?:[number,number][];controller_goal?:[number,number]|null;effective_samples?:number|null;valid_samples?:number|null;total_samples?:number|null;sample_validity?:boolean[];sampling?:string|null;
 remaining_distance?:number|null;compute_ms?:number|null;command_world:[number,number,number];trajectory:[number,number][];sample_trajectories:[number,number][][];
}
// A* encodes zero as 0, hard collision as 255 and soft cost logarithmically.
// Values >= 100 share the strongest display colour; planning has no such cap.
export function inflationPixels(grid:NavigationGrid){
 const pixels=new Uint8ClampedArray(grid.width*grid.height*4);
 for(let y=0;y<grid.height;y++)for(let x=0;x<grid.width;x++){
  const v=grid.data[y*grid.width+x],i=((grid.height-1-y)*grid.width+x)*4;
  if(v===255){pixels[i]=160;pixels[i+1]=20;pixels[i+2]=20;pixels[i+3]=115;}
  else if(v>0){const t=(v-1)/253;pixels[i]=245;pixels[i+1]=Math.round(190-150*Math.sqrt(t));pixels[i+2]=15;pixels[i+3]=Math.round(45+125*Math.sqrt(t));}
 }
 return pixels;
}
// Same padded Euclidean distance transform and A* cost as route_mppi.py.
// This preview uses the current observation and the next-run UI parameters.
export function previewInflation(snapshot:NavigationSnapshot|null, config:MppiConfig|null):NavigationGrid|null {
 if(!snapshot||snapshot.state!=='tracking'||!config)return null;
 const support=snapshot.support_grid??snapshot.grid;
 const pair=denoisePair(snapshot);
 const obstacle=snapshot.denoise ? (pair && snapshot.time_ns!=null && snapshot.time_ns-pair.time_ns<=300_000_000 ? pair.grid : null) : snapshot.current_obstacle_grid;
 const validGrid=(g:NavigationGrid|null|undefined)=>!!g&&Number.isInteger(g.width)&&Number.isInteger(g.height)&&g.width>0&&g.height>0&&g.width*g.height<=250000&&Number.isFinite(g.resolution)&&g.resolution>0&&Array.isArray(g.origin)&&g.origin.length===2&&g.origin.every(Number.isFinite)&&Array.isArray(g.data)&&g.data.length===g.width*g.height;
 if(!support||!obstacle||!validGrid(support)||!validGrid(obstacle))return null;
 const w=support.width,h=support.height,pw=w+2,ph=h+2,inf=1e20;
 const f=new Float64Array(pw*ph);
 for(let y=1;y<=h;y++)for(let x=1;x<=w;x++){
  const px=support.origin[0]+(x-.5)*support.resolution,py=support.origin[1]+(y-.5)*support.resolution;
  const ox=Math.floor((px-obstacle.origin[0])/obstacle.resolution),oy=Math.floor((py-obstacle.origin[1])/obstacle.resolution);
  f[y*pw+x]=(ox>=0&&oy>=0&&ox<obstacle.width&&oy<obstacle.height&&obstacle.data[oy*obstacle.width+ox]===100)?0:inf;
 }
 function edt(input:Float64Array):Float64Array {
  const n=input.length,v=new Int32Array(n),z=new Float64Array(n+1),out=new Float64Array(n);let k=0;z[0]=-Infinity;z[1]=Infinity;
  for(let q=1;q<n;q++){let s=0;do{s=((input[q]+q*q)-(input[v[k]]+v[k]*v[k]))/(2*(q-v[k]));if(s<=z[k])k--;else break;}while(k>=0);k++;v[k]=q;z[k]=s;z[k+1]=Infinity;}
  k=0;for(let q=0;q<n;q++){while(z[k+1]<q)k++;out[q]=(q-v[k])**2+input[v[k]];}return out;
 }
 const temp=new Float64Array(pw*ph);
 for(let y=0;y<ph;y++)temp.set(edt(f.slice(y*pw,(y+1)*pw)),y*pw);
 const dist=new Float64Array(pw*ph);
 for(let x=0;x<pw;x++){const col=new Float64Array(ph);for(let y=0;y<ph;y++)col[y]=temp[y*pw+x];const d=edt(col);for(let y=0;y<ph;y++)dist[y*pw+x]=d[y];}
 const data=new Array<number>(w*h).fill(0);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const gap=Math.sqrt(dist[(y+1)*pw+x+1])*support.resolution-support.resolution*Math.SQRT2/2-config.radius;
  if(gap<=0)data[y*w+x]=255;
  else if(config.margin>0&&config.obstacle_weight>0&&gap<config.margin){const cost=config.obstacle_weight*(config.margin/gap-1);data[y*w+x]=1+Math.floor(253*Math.min(Math.log1p(cost)/Math.log(101),1));}
 }
 return {width:w,height:h,resolution:support.resolution,origin:support.origin,data};
}
export interface NavigationResult {robot_scale?:number;available:boolean;reason:string;runtime_generation:string|null;snapshot:NavigationSnapshot|null}
// The source raster is y-up; canvas pixel rows are y-down. Never interpolate cells.
export function gridPixels(grid:NavigationGrid,removedFrom?:NavigationGrid){
 const pixels=new Uint8ClampedArray(grid.width*grid.height*4);
 for(let y=0;y<grid.height;y++)for(let x=0;x<grid.width;x++){
  const value=grid.data[y*grid.width+x],shade=value===100?28:value===0?255:190;
  const i=((grid.height-1-y)*grid.width+x)*4;pixels[i]=pixels[i+1]=pixels[i+2]=shade;pixels[i+3]=255;
  if(removedFrom?.data[y*grid.width+x]===100&&value===-1){pixels[i]=182;pixels[i+1]=93;pixels[i+2]=13;}
 }
 return pixels;
}
export function heading(q:NavigationSnapshot['orientation_xyzw']){return q?Math.atan2(2*(q[3]*q[2]+q[0]*q[1]),1-2*(q[1]**2+q[2]**2)):0;}

export interface DenoiseResult {
 generation:number[];resets:number;source_epoch:number;sequence:number;time_ns:number;map_revision:number;
 position_m:[number,number,number]|null;orientation_xyzw:[number,number,number,number]|null;trajectory:[number,number,number][];
 raw_grid:NavigationGrid;grid:NavigationGrid;raw_hit_cells:number;removed_cells:number;kept_hit_cells:number;unconfirmed_cells:number;
 evidence_points:number;model_candidates:number;model_sha256:string;threshold:number;model_resolution:number;
 timings_ms:{features:number;network:number;total:number};
}
export interface NavigationDenoise {state:'pending'|'unavailable'|'ready';reason?:string|null;result:DenoiseResult|null}
// A comparison always uses the raw raster carried by the inference result itself.
export function denoisePair(snapshot:NavigationSnapshot|null){
 const result=snapshot?.state==='tracking'&&snapshot.denoise?.state==='ready'?snapshot.denoise.result:null;
 if(!result||result.sequence>(snapshot?.sequence??-1)||result.resets!==(snapshot?.resets??0)||result.source_epoch!==(snapshot?.source_epoch??0)||JSON.stringify(result.generation)!==JSON.stringify(snapshot?.generation)||snapshot?.time_ns==null||snapshot.time_ns-result.time_ns<0||snapshot.time_ns-result.time_ns>1e9)return null;
 return result;
}

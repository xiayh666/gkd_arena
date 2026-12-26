import {useEffect,useState} from 'react';
import {Box,Typography} from '@mui/material';
import type {SceneInstance,SceneObject} from '../api';
import type {SimulationFrame,LiveView} from './runtime';

export function PlanView({simulation,instances,objects,selected,follow,onSelect,field}:{
  simulation?:LiveView;instances:SceneInstance[];objects:SceneObject[];
  selected:string|null;follow:boolean;onSelect:(id:string|null)=>void;field:boolean;
}) {
  const [state,setState]=useState<SimulationFrame>();
  useEffect(()=>{
    setState(undefined);
    return simulation?.subscribe(setState);
  },[simulation]);
  const items = [...instances,...objects].map(item=>{
    const pose = state?.poses.find(r=>r.id===item.id);
    const [x,y,,w,i,j,k] = pose?.base??item.translation_m;
    const yaw = pose ? Math.atan2(2*(w*k+i*j),1-2*(j*j+k*k)) : item.yaw_rad;
    return {item,x,y,yaw,pose};
  });
  const center=follow?items.find(r=>r.item.id===selected):undefined;
  const view=center?[center.x-2,-center.y-1.5,4,3]:[-7,-5,14,10];
  return <Box sx={{position:'absolute',inset:0,bgcolor:'background.default'}}>
    <svg width="100%" height="100%" role="img" aria-label="场景平面图" viewBox={view.join(' ')}
      onClick={()=>onSelect(null)}>
      <defs>
        <pattern id="plan-grid" width="1" height="1" patternUnits="userSpaceOnUse">
          <path d="M1 0H0V1" fill="none" stroke="#d4cede" strokeWidth=".018"/>
        </pattern>
      </defs>
      <rect x="-100" y="-100" width="200" height="200" fill="url(#plan-grid)"/>
      {field&&<rect x="-6.3" y="-4.3" width="12.6" height="8.6" fill="none" stroke="#787282" strokeWidth=".08"/>}
      {items.map(({item,x,y,yaw,pose})=><g key={item.id} onClick={event=>{event.stopPropagation();onSelect(item.id);}}
        style={{cursor:'pointer'}}>
        {pose?.head&&<circle cx={pose.head[0]} cy={-pose.head[1]} r=".12" fill="#8f9eaf"/>}
        <g transform={'translate('+x+' '+(-y)+') rotate('+(-yaw*180/Math.PI)+')'}>
          {selected===item.id&&<circle r=".46" fill="#6750a411" stroke="#6750a4" strokeWidth=".018"/>}
          {'geometry' in item ? item.geometry.kind==='box' ?
            <rect x={-item.geometry.size_m[0]/2} y={-item.geometry.size_m[1]/2}
              width={item.geometry.size_m[0]} height={item.geometry.size_m[1]} fill={item.color}/> :
            <circle r={item.geometry.radius_m} fill={item.color}/> :
            <>
              <rect x="-.25" y="-.24" width=".5" height=".5" rx=".065" fill="#463b59"/>
              {[-.26,.26].flatMap(a=>[-.18,.18].map(b=><rect key={a+' '+b} x={a-.04} y={b-.075} width=".08" height=".15" rx=".015" fill="#18151e"/>))}
              <path d="M-.1 .05L0 -.14L.1 .05L0 0Z" transform={pose?.links?'rotate(90)':undefined} fill={pose?.enabled?'#73e6c0':'#eaddff'}/>
            </>}
        </g>
        <text x={x} y={-y+.66} textAnchor="middle" fontSize={center?.item.id===item.id ? .09 : .17} fill="#494251">{item.id}</text>
      </g>)}
    </svg>
    <Typography variant="caption" sx={{position:'absolute',bottom:10,left:14,color:'text.secondary'}}>
      WebGL 不可用 · 显示平面位置，地形和姿态以仿真为准
    </Typography>
  </Box>;
}

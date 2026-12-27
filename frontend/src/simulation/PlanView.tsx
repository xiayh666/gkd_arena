import {useEffect,useState} from 'react';
import {Box,Typography} from '@mui/material';
import type {SceneInstance,SceneObject} from '../api';
import type {SimulationFrame,LiveView} from './runtime';
import {planProjection} from './plan-projection';

export function PlanView({simulation,instances,objects,selected,follow,onSelect,field}:{
  simulation?:LiveView;instances:SceneInstance[];objects:SceneObject[];
  selected:string|null;follow:boolean;onSelect:(id:string|null)=>void;field:boolean;
}) {
  const [state,setState]=useState<SimulationFrame>();
  useEffect(()=>{
    setState(undefined);
    return simulation?.subscribe(setState);
  },[simulation]);
  const poses = new Map(state?.poses.map(pose => [pose.id,pose]));
  const items = [...instances,...objects].map(item => planProjection(item,poses.get(item.id)));
  const center=follow?items.find(r=>r.item.id===selected):undefined;
  const zoom = center ? Math.max(.2,center.scale) : items.reduce((factor,{x,y,radius,pose,scale}) => {
    const head = pose?.head;
    return Math.max(factor, (Math.abs(x)+radius)/6.5, (Math.abs(y)+radius)/4.6,
      head ? (Math.abs(head[0])+.12*scale)/6.5 : 0, head ? (Math.abs(head[1])+.12*scale)/4.6 : 0);
  },1);
  const view=center?[center.x-2*zoom,center.y-1.5*zoom,4*zoom,3*zoom]:[-7*zoom,-5*zoom,14*zoom,10*zoom];
  const labelSize = (center ? .09 : .17) * zoom;
  return <Box sx={{position:'absolute',inset:0,bgcolor:'background.default'}}>
    <svg width="100%" height="100%" role="img" aria-label="场景平面图" viewBox={view.join(' ')}
      onClick={()=>onSelect(null)}>
      <defs>
        <pattern id="plan-grid" width="1" height="1" patternUnits="userSpaceOnUse">
          <path d="M1 0H0V1" fill="none" stroke="#d4cede" strokeWidth=".018"/>
        </pattern>
      </defs>
      <rect x={view[0]} y={view[1]} width={view[2]} height={view[3]} fill="url(#plan-grid)"/>
      {field&&<rect x="-6.3" y="-4.3" width="12.6" height="8.6" fill="none" stroke="#787282" strokeWidth=".08"/>}
      {items.map(({item,x,y,polygon,radius,axis,pose,scale})=><g key={item.id} onClick={event=>{event.stopPropagation();onSelect(item.id);}}
        style={{cursor:'pointer'}}>
        {pose?.head&&<circle cx={pose.head[0]} cy={-pose.head[1]} r={.12*scale} fill="#8f9eaf"/>}
        <g transform={'translate('+x+' '+y+')'}>
          {selected===item.id&&<circle r={radius+.04*zoom} fill="#6750a411" stroke="#6750a4" strokeWidth={.018*zoom}/>}
          {polygon ? <polygon points={polygon.join(' ')} fill={'geometry' in item ? item.color : '#463b59'}/> :
            'geometry' in item && <circle r={radius} fill={item.color}/>}
          {!('geometry' in item) && <g transform={'matrix('+axis.join(' ')+')'}>
              {[-.26,.26].flatMap(a=>[-.18,.18].map(b=><rect key={a+' '+b} x={a-.04} y={b-.075} width=".08" height=".15" rx=".015" fill="#18151e"/>))}
              <path d="M-.1 .05L0 -.14L.1 .05L0 0Z" transform={pose?.links?'rotate(90)':undefined} fill={pose?.enabled?'#73e6c0':'#eaddff'}/>
          </g>}
          <text y={radius+labelSize*1.4} textAnchor="middle" fontSize={labelSize} fill="#494251">{item.id}</text>
        </g>
      </g>)}
    </svg>
    <Typography variant="caption" sx={{position:'absolute',bottom:10,left:14,color:'text.secondary'}}>
      WebGL 不可用 · 显示平面位置，地形和姿态以仿真为准
    </Typography>
  </Box>;
}

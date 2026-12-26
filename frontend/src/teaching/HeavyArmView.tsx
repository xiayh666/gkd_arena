import {sample} from '../core/sampling';
import {workspaceResponse} from '../downloads/workspace';
import {Box,Stack,Typography} from '@mui/material';
import {useEffect,useId,useRef,useState,type PointerEvent,type MutableRefObject} from 'react';

import {Magnet} from 'lucide-react';
import {armPoints,badge,grabPoint,grabFraction,jointDrag,pickHandle,solveGrab,type DragInput,type Handle,type Point} from './heavy-arm-drag';
export type {DragInput} from './heavy-arm-drag';

type Gesture={id:number;handle:Handle;start:Point;cursor:Point;initial:number[];fraction:number;zoom:number;offset:Point};
type Props={robot:string;side:number;enabled:boolean;connected:boolean;tool:boolean;drag:MutableRefObject<DragInput|null>};

export default function HeavyArmView({robot,side,enabled,connected,tool,drag}:Props){
 const pattern=useId();
 const [angles,setAngles]=useState<number[]|null>(null);
 const [gesture,setGesture]=useState<Gesture|null>(null);
 const [hover,setHover]=useState<Handle|null>(null);
 const pointer=useRef<Gesture|null>(null);
 const received=useRef(0);
 const reset=()=>{pointer.current=null;drag.current=null;setGesture(null);setHover(null);};
 useEffect(()=>{
  if(!enabled)return;
  const cancel = sample<Record<string, number>>({
   interval: 80, timeout: 240,
   async read(signal) {
    const r = await workspaceResponse('/api/v1/robots/' + encodeURIComponent(robot) + '/arm-positions', {signal});
    if (!r.ok) throw Error('关节反馈不可用');
    return r.json();
   },
   accept(data) {
    const q = ['base','shoulder','elbow','wrist'].map(j => data['arm_' + (side ? 'right' : 'left') + '_' + j]);
    received.current = performance.now();
    setAngles(q.every(Number.isFinite) ? q : null);
   },
   unavailable: () => setAngles(null),
  });
  return () => { cancel(); drag.current = null; };
 },[enabled,robot,side,drag]);
 const ready=!!angles&&connected&&enabled;
 const points=angles?armPoints(angles):[];
 const tip=points[3];
 const zoom=gesture?.zoom??Math.min(260,...points.map(([x,y])=>Math.min(134/Math.abs(x),76/Math.abs(y))));
 const project=([x,y]:Point):Point=>[160+x*zoom,100-y*zoom];
 const pixels=points.map(project);
 const baseIcon:Point=tip?badge(pixels,0):[0,0];
 const tipIcon:Point=tip?badge(pixels,3,baseIcon):[0,0];
 const active=gesture?.handle??hover;
 const target:Point|undefined=gesture?[gesture.cursor[0]+gesture.offset[0],gesture.cursor[1]+gesture.offset[1]]:undefined;
 const link=typeof gesture?.handle==='number'?gesture.handle:2;
 const pose=gesture&&target&&gesture.handle!=='base'
  ?solveGrab(gesture.initial,link,gesture.fraction,[(target[0]-160)/zoom,(100-target[1])/zoom],side):null;
 useEffect(()=>{
  if(!ready){reset();return;}
  if(!gesture||!angles||pointer.current!==gesture)return;
  const expires=received.current+240;
  if(gesture.handle==='base'){
   const delta=(gesture.start[0]-gesture.cursor[0])/95;
   drag.current=jointDrag(side,0,gesture.initial[0]+delta-angles[0],expires);
  }else if(pose){
   drag.current={kind:'pose',side,angles:pose,expires};
  }
 },[angles,ready,gesture,side]);

 function track(e:PointerEvent<SVGSVGElement>,down=false){
  if(!ready||!angles||(!down&&pointer.current&&pointer.current.id!==e.pointerId))return;
  const matrix=e.currentTarget.getScreenCTM();
  if(!matrix)return;
  const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
  const cursor:Point=[p.x,p.y];
  const handle=pickHandle(cursor,pixels,baseIcon,tipIcon);
  if(down){
   if(!e.isPrimary||e.button!==0||pointer.current||(handle==='space'&&!tool))return;
   e.currentTarget.setPointerCapture(e.pointerId);
   const link=typeof handle==='number'?handle:2;
   const fraction=typeof handle==='number'?grabFraction(pixels,link,cursor):1;
   const grabbed=grabPoint(pixels,link,fraction);
   const offset:Point=handle==='space'||handle==='base'?[0,0]:[grabbed[0]-p.x,grabbed[1]-p.y];
   pointer.current={id:e.pointerId,handle,initial:angles,fraction,start:cursor,cursor,zoom,offset};
  }
  const g=pointer.current;
  if(!g){setHover(handle);return;}
  pointer.current={...g,cursor};
  setGesture(pointer.current);
 }
 const finish=(e:PointerEvent<SVGSVGElement>)=>{if(e.pointerId===pointer.current?.id)reset();};
 const from=gesture&&typeof gesture.handle==='number'?grabPoint(pixels,link,gesture.fraction):gesture?.handle==='base'?baseIcon:pixels[3];
 return <Box>
  <Box sx={{position:'relative',color:'primary.main',bgcolor:'action.hover',borderRadius:'10px',overflow:'hidden',py:.75}}>
   <Typography sx={{px:1.25,pointerEvents:'none',fontSize:12,color:'text.secondary'}}>{!angles?'等待关节反馈':ready?'抓住连杆移动，松开保持':'侧视图'}</Typography>
   <svg viewBox="0 0 320 200" width="100%" aria-label="机械臂侧视图" data-ready={!!angles}
    style={{display:'block',maxHeight:280,touchAction:ready?'none':'auto',userSelect:'none',
     cursor:!ready?'default':gesture?'grabbing':active==='base'?'ew-resize':active!==null&&active!=='space'?'grab':tool?'crosshair':'default'}}
    onPointerDown={e=>track(e,true)} onPointerMove={e=>track(e)}
    onPointerLeave={()=>setHover(null)} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    <defs><pattern id={pattern} width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r=".8" fill="currentColor" opacity=".21"/></pattern></defs>
    <rect width="320" height="200" fill={'url(#'+pattern+')'}/>
    <path d="M12 100H308M160 12V188" stroke="currentColor" opacity=".2" strokeDasharray="4 4"/>
    {tip&&<>
     {[baseIcon,tipIcon].map(([x,y],i)=><line key={i} x1={pixels[i*3][0]} y1={pixels[i*3][1]} x2={x} y2={y} stroke="currentColor" strokeDasharray="3 2" strokeWidth={2}/>)}
     {pixels.slice(1).map(([x,y],i)=><g key={i} data-link={i} stroke="currentColor" strokeLinecap="round">
      {active===i&&<line x1={pixels[i][0]} y1={pixels[i][1]} x2={x} y2={y} strokeWidth={20} opacity=".16"/>}
      <line data-segment={i} x1={pixels[i][0]} y1={pixels[i][1]} x2={x} y2={y} strokeWidth={active===i?10:8-i} opacity={active===i?1:.6+i*.17}/>
     </g>)}
     {pixels.map(([x,y],i)=><circle key={i} cx={x} cy={y} r={i===3?3:4} fill="white" stroke="currentColor" strokeWidth={2}/>)}
     <g transform={`translate(${baseIcon.join(' ')})`} data-handle="base" aria-label="基座">
      <title>基座 · 左右拖动旋转</title>
      <circle r="14" fill="white" stroke="currentColor" strokeWidth={active==='base'?3:1.5}/>
      <path d="M-9 7H9M-7 4H7L4-2H-4ZM0-2V-6M-7-6H7M-5-8L-7-6L-5-4M5-8L7-6L5-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
     </g>
     <g transform={`translate(${tipIcon.join(' ')})`} data-handle="tip" aria-label="末端">
      <title>末端 · 拖动磁铁移动</title>
      <circle r={active==='tip'?16:14} fill="currentColor"/>
      <Magnet x={-9} y={-9} size={18} color="white"/>
     </g>
     {pose&&<polyline data-preview="ik" points={armPoints(pose).map(p=>project(p).join(',')).join(' ')}
      fill="none" stroke="currentColor" strokeWidth={4} strokeDasharray="5 4" opacity=".55" pointerEvents="none"/>}
     {target&&<g stroke="currentColor" fill="none" pointerEvents="none">
      <circle cx={from[0]} cy={from[1]} r="4" fill="white" strokeWidth="2"/>
      <line x1={from[0]} y1={from[1]} x2={target[0]} y2={target[1]} strokeDasharray="3 3"/>
      <circle cx={target[0]} cy={target[1]} r="6"/>
     </g>}
    </>}
   </svg>
   {tip&&<Typography sx={{px:1.25,textAlign:'right',pointerEvents:'none',fontSize:12,fontVariantNumeric:'tabular-nums'}}>前向 {Math.round(tip[0]*1000)} · 高度 {Math.round(tip[1]*1000)} mm</Typography>}
  </Box>
  <Stack direction="row" sx={{justifyContent:"space-between",mt:1,color:'text.secondary',fontSize:12,fontVariantNumeric:'tabular-nums'}}>
   {['基座','肩','肘','腕'].map((name,i)=><span key={name}>{name} {angles?Math.round(angles[i]*180/Math.PI)+'°':'—'}</span>)}
  </Stack>
 </Box>;
}

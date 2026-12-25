import {useEffect,useRef} from 'react';
import {gridPixels,inflationPixels,heading,denoisePair,type NavigationSnapshot,type NavigationGrid} from './navigation-view';
export default function NavigationMap({snapshot,identity,presentation='raw',showRemoved=true,showChart=false,showInflation=true,previewCost=null,route=[],editing=false,onPlace}:{route?:[number,number][];editing?:boolean;onPlace?:(point:[number,number])=>void;snapshot:NavigationSnapshot|null;identity:string;presentation?:'raw'|'denoise'|'compare'|'support';showRemoved?:boolean;showChart?:boolean;showInflation?:boolean;previewCost?:NavigationGrid|null}){
 const ref=useRef<HTMLCanvasElement>(null),redraw=useRef<()=>void>(()=>{}),current=useRef({snapshot,presentation,showRemoved,showChart,showInflation,previewCost,route,editing,onPlace});current.current={snapshot,presentation,showRemoved,showChart,showInflation,previewCost,route,editing,onPlace};
 useEffect(()=>{
  const canvas=ref.current;if(!canvas)return;const context=canvas.getContext('2d');if(!context)return;
  let placed=false,downAt:number[]|null=null,worldAt:((x:number,y:number)=>[number,number])|null=null;
  let zoom=1,pan=[0,0],drag:number[]|null=null,fit:{cx:number;cy:number;width:number;height:number}|null=null;
  function draw(){
   if(!canvas||!context)return;const w=canvas.clientWidth,h=canvas.clientHeight,dpr=Math.min(window.devicePixelRatio||1,2);
   if(!w||!h)return;
   canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);context.setTransform(dpr,0,0,dpr,0,0);context.fillStyle='#eef0f4';context.fillRect(0,0,w,h);
   const {snapshot:s,presentation:mode,showRemoved:mark}=current.current;
   const live=s?.state==='tracking'?(s.current_obstacle_grid??s.grid):null;
   const pair=denoisePair(s),raw=pair?.raw_grid??live,cleaned=pair?.grid??null;
   const support=s?.state==='tracking'?s.support_grid??null:null;
   const reference=mode==='support'?support:mode==='raw'?live:raw;if(!reference)return;
   if(!fit)fit={cx:reference.origin[0]+reference.width*reference.resolution/2,cy:reference.origin[1]+reference.height*reference.resolution/2,width:reference.width*reference.resolution,height:reference.height*reference.resolution};
   const views=mode==='compare'?[raw,cleaned]:[mode==='support'?support:mode==='denoise'?cleaned:live];
   const paneWidth=mode==='compare'?(w-1)/2:w;
   views.forEach((g,index)=>{
    const left=index*(paneWidth+1);context.save();context.beginPath();context.rect(left,0,paneWidth,h);context.clip();
    if(!g){context.fillStyle='#625b71';context.font='14px sans-serif';context.textAlign='center';context.fillText('等待当前会话的去噪结果',left+paneWidth/2,h/2);context.restore();return;}
    const scale=Math.max(.01,Math.min((paneWidth-40)/fit!.width,(h-40)/fit!.height))*zoom,x=left+paneWidth/2+(g.origin[0]-fit!.cx)*scale+pan[0],y=h/2-(g.origin[1]+g.height*g.resolution-fit!.cy)*scale+pan[1];
    const raster=document.createElement('canvas');raster.width=g.width;raster.height=g.height;const ctx=raster.getContext('2d');if(!ctx){context.restore();return;}
    const pixels=ctx.createImageData(g.width,g.height);pixels.data.set(gridPixels(g,mark&&g===cleaned&&raw?raw:undefined));ctx.putImageData(pixels,0,0);context.imageSmoothingEnabled=false;context.drawImage(raster,x,y,g.width*g.resolution*scale,g.height*g.resolution*scale);
    if(index===0)worldAt=(px,py)=>[(px-x)/scale+g.origin[0],g.origin[1]+g.height*g.resolution-(py-y)/scale];
    const xy=(p:number[])=>[x+(p[0]-g.origin[0])*scale,y+(g.origin[1]+g.height*g.resolution-p[1])*scale];
    const cost=current.current.showInflation?(s?.planning?.inflation_cost_grid??current.current.previewCost):null;
    if(cost&&cost.data.length===cost.width*cost.height){const overlay=document.createElement('canvas');overlay.width=cost.width;overlay.height=cost.height;const oc=overlay.getContext('2d');if(oc){const image=oc.createImageData(cost.width,cost.height);image.data.set(inflationPixels(cost));oc.putImageData(image,0,0);const [cx,cy]=xy([cost.origin[0],cost.origin[1]+cost.height*cost.resolution]);context.drawImage(overlay,cx,cy,cost.width*cost.resolution*scale,cost.height*cost.resolution*scale);}}
    const pose=s;
    context.strokeStyle='rgba(85,94,106,.32)';context.lineWidth=1;context.beginPath();pose?.trajectory.forEach((p,i)=>{const [px,py]=xy(p);if(i)context.lineTo(px,py);else context.moveTo(px,py);});context.stroke();
    const applied=s?.planning?.config,sac=s?.planning?.sampling==='sac_mecanum_pretrained',pathMargin=sac?0:(applied?.margin??0);
    if(pose?.position_m&&applied){const [px,py]=xy(pose.position_m),meter=scale,overlap=s?.planning?.reason==='obstacle_overlaps_current_footprint';context.save();context.fillStyle='rgba(103,80,164,.05)';context.strokeStyle='rgba(103,80,164,.6)';context.lineWidth=1.5;if(!sac){context.setLineDash([4,3]);context.beginPath();context.arc(px,py,(applied.radius+pathMargin)*meter,0,Math.PI*2);context.fill();context.stroke();context.setLineDash([]);}context.strokeStyle=overlap?'rgba(179,38,30,.6)':'rgba(103,80,164,.5)';context.beginPath();context.arc(px,py,applied.radius*meter,0,Math.PI*2);if(overlap){context.fillStyle='rgba(179,38,30,.10)';context.fill();}context.stroke();context.restore();}
    if(pose?.position_m){const [px,py]=xy(pose.position_m);context.save();context.translate(px,py);context.rotate(-heading(pose.orientation_xyzw));context.fillStyle='#7256b8';context.strokeStyle='#fff';context.lineWidth=2;context.beginPath();context.moveTo(10,0);context.lineTo(-7,-6);context.lineTo(-4,0);context.lineTo(-7,6);context.closePath();context.fill();context.stroke();context.restore();}
    const line=(points:number[][],color:string,width:number)=>{context.strokeStyle=color;context.lineWidth=width;context.beginPath();points.forEach((p,i)=>{const [px,py]=xy(p);if(i)context.lineTo(px,py);else context.moveTo(px,py);});context.stroke();};
    const plan=s?.planning;
    if(current.current.showChart&&plan?.route_chart){
     context.save();context.strokeStyle='rgba(0,135,160,.65)';context.fillStyle='rgba(0,155,180,.07)';context.lineWidth=1;
     for(const quad of plan.route_chart.quads){const centerline=plan.route_chart.route;const qi=plan.route_chart.quads.indexOf(quad);const a=xy(quad[0]),b=xy(quad[1]),c=xy(quad[2]),d=xy(quad[3]),u=xy(centerline[qi]),v=xy(centerline[qi+1]);context.beginPath();context.moveTo(...a as [number,number]);for(const p of [b,c,d,a])context.lineTo(...p as [number,number]);context.fill();context.stroke();for(const p of [[a,v],[d,v]]){context.beginPath();context.moveTo(...p[0] as [number,number]);context.lineTo(...p[1] as [number,number]);context.stroke();}context.beginPath();context.moveTo(...u as [number,number]);context.lineTo(...v as [number,number]);context.stroke();}context.restore();
    }
    plan?.sample_trajectories?.forEach((points,i)=>line(points,plan.sample_validity?.[i]===false?'rgba(179,38,30,.2)':'rgba(46,125,100,.2)',1));
    const astarTracking=plan?.sampling==='astar_tracking';
    if(plan?.local_path?.length){if(!astarTracking)context.setLineDash([5,4]);line(plan.local_path,astarTracking?'#16836b':plan.path_source?.startsWith('astar')||plan.path_source?.startsWith('weighted_grid')?'#9a6700':'#4264b0',astarTracking?3:1.5);context.setLineDash([]);}
    if(plan?.trajectory?.length&&!astarTracking){if(applied)line(plan.trajectory,'rgba(22,131,107,.08)',Math.max(3,2*(applied.radius+pathMargin)*scale));line(plan.trajectory,'#16836b',3);}
    const shown=current.current.editing?current.current.route:plan?.route?.length?plan.route:current.current.route;
    line(shown,'#4264b0',2);
    shown.forEach((p,i)=>{const [px,py]=xy(p);context.fillStyle='#4264b0';context.beginPath();context.arc(px,py,4,0,Math.PI*2);context.fill();context.font='bold 12px sans-serif';context.textAlign='left';context.fillText(String(i+1),px+7,py-6);});
    const markers:{x:number;y:number;colors:string[];labels:string[]}[]=[];
    for(const [point,color,label] of [[plan?.goal,'#b3261e','原目标'],[plan?.local_goal,'#4264b0',plan?.sampling==='sac_mecanum_pretrained'?'当前路点':'路线临时点'],[plan?.effective_goal,'#b36a0c','局部通行点'],[plan?.controller_goal,'#16836b','局部跟踪点']] as const){if(point){const [px,py]=xy([...point]);const group=markers.find(m=>Math.hypot(m.x-px,m.y-py)<14);if(group){group.colors.push(color);group.labels.push(label);}else markers.push({x:px,y:py,colors:[color],labels:[label]});}}
    markers.forEach(({x:px,y:py,colors,labels})=>{const label=labels.includes('原目标')?'原目标':labels.includes('路线临时点')?'临时点':labels[0];context.strokeStyle=colors[0];context.lineWidth=2;context.beginPath();context.arc(px,py,7,0,Math.PI*2);context.stroke();context.font='11px sans-serif';context.textAlign='left';context.fillStyle=colors[0];const width=context.measureText(label).width;context.fillText(label,Math.min(left+paneWidth-width-8,Math.max(left+8,px+12)),py+20);});
    const meter=scale;context.strokeStyle='#555e6a';context.lineWidth=2;context.beginPath();context.moveTo(left+24,h-24);context.lineTo(left+24+meter,h-24);context.stroke();context.fillStyle='#555e6a';context.font='12px sans-serif';context.textAlign='left';context.fillText('1 m',left+24,h-32);context.restore();
   });
   if(mode==='compare'){context.fillStyle='#c9c4d0';context.fillRect(paneWidth,0,1,h);}
  }
  const wheel=(event:WheelEvent)=>{event.preventDefault();zoom=Math.min(16,Math.max(.25,zoom*Math.exp(-event.deltaY*.001)));draw();};
  const down=(e:PointerEvent)=>{if(e.button!==0)return;placed=false;downAt=[e.clientX,e.clientY];drag=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId);};
  const move=(e:PointerEvent)=>{if(!drag)return;if(downAt&&Math.hypot(e.clientX-downAt[0],e.clientY-downAt[1])>4)placed=true;pan=[pan[0]+e.clientX-drag[0],pan[1]+e.clientY-drag[1]];drag=[e.clientX,e.clientY];draw();};
  const up=(e:PointerEvent)=>{if(drag&&!placed&&current.current.editing&&worldAt){const rect=canvas.getBoundingClientRect();current.current.onPlace?.(worldAt(e.clientX-rect.left,e.clientY-rect.top));}drag=null;downAt=null;};const cancel=()=>{drag=null;downAt=null;};const reset=()=>{zoom=1;pan=[0,0];fit=null;draw();};
  canvas.addEventListener('wheel',wheel,{passive:false});canvas.addEventListener('pointerdown',down);canvas.addEventListener('pointermove',move);canvas.addEventListener('pointerup',up);canvas.addEventListener('pointercancel',cancel);canvas.addEventListener('dblclick',reset);
  redraw.current=draw;const resize=new ResizeObserver(draw);resize.observe(canvas);draw();
  return()=>{redraw.current=()=>{};resize.disconnect();canvas.removeEventListener('wheel',wheel);canvas.removeEventListener('pointerdown',down);canvas.removeEventListener('pointermove',move);canvas.removeEventListener('pointerup',up);canvas.removeEventListener('pointercancel',cancel);canvas.removeEventListener('dblclick',reset);};
 },[identity]);
 useEffect(()=>{redraw.current();},[snapshot,identity,presentation,showRemoved,showChart,showInflation,previewCost,route,editing]);
 return <canvas ref={ref} data-sequence={snapshot?.sequence??''} aria-label={presentation==='support'?'局部地面支撑与规划':presentation==='compare'?'导航原始与降噪对照':presentation==='denoise'?'模型去噪栅格':'黑白栅格与LIO轨迹'} draggable={false} style={{width:'100%',height:'100%',display:'block',touchAction:'none',cursor:editing?'crosshair':'grab'}}/>;
}

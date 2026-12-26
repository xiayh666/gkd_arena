import {resourceResponse} from '../downloads/resources';
import {DownloadGate} from '../downloads/DownloadGate';
import {loadBinary} from '../downloads/library';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Box,Button,Chip,CircularProgress,LinearProgress,Slider,TextField,IconButton,Stack,ToggleButton,ToggleButtonGroup,Tooltip,Typography} from '@mui/material';
import {ArrowLeft,Focus,Minus,Plus,RotateCcw} from 'lucide-react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
const BASE='/experiments/obstacles-v2/';
import {decodeSimulation,validNoiseDensity,type ExperimentCell as Cell,type ExperimentData as Data,type ExperimentLoaded as Loaded} from './obstacle-simulation';
import {useNotifications} from '../ui/notifications';
type View={zoom:number;x:number;y:number};
const INITIAL:View={zoom:1,x:.5,y:.5};
const names=['干净参考','加入随机噪点','区域去噪结果'];
const status=(v:number)=>v===100?'保留区域':'不保留区域';
function Raster({data,index,selected,onSelect,view,onView}:{data:Data;index:number;selected:number;onSelect:(n:number)=>void;view:View;onView:(v:View)=>void}){
 const ref=useRef<HTMLCanvasElement>(null),transform=useRef({s:1,x:0,y:0}),drag=useRef<{x:number;y:number;view:View;moved:boolean}|null>(null);
 useEffect(()=>{
  const canvas=ref.current;if(!canvas)return;const context=canvas.getContext('2d');if(!context)return;
  const paint=()=>{const rect=canvas.getBoundingClientRect(),dpr=window.devicePixelRatio||1;canvas.width=rect.width*dpr;canvas.height=rect.height*dpr;context.setTransform(dpr,0,0,dpr,0,0);context.fillStyle='#f5f3f7';context.fillRect(0,0,rect.width,rect.height);
   const s=Math.min((rect.width-28)/data.width,(rect.height-28)/data.height)*view.zoom,ox=rect.width/2-view.x*data.width*s,oy=rect.height/2-view.y*data.height*s;transform.current={s,x:ox,y:oy};const values=index===0?data.geometry:index===1?data.hits:data.model;
   const raster=document.createElement('canvas');raster.width=data.width;raster.height=data.height;const rasterContext=raster.getContext('2d');if(!rasterContext)return;const pixels=rasterContext.createImageData(data.width,data.height);
   for(let y=0;y<data.height;y++)for(let x=0;x<data.width;x++){const v=values[y*data.width+x],color=v===100?(data.geometry[y*data.width+x]===100?[103,80,164]:[217,98,29]):v===0?[255,255,255]:[213,209,219],offset=((data.height-1-y)*data.width+x)*4;pixels.data.set([...color,255],offset);}rasterContext.putImageData(pixels,0,0);
   context.save();context.translate(ox,oy);context.scale(s,s);context.imageSmoothingEnabled=false;context.drawImage(raster,0,0);
   if(selected>=0){const x=selected%data.width+.5,y=data.height-Math.floor(selected/data.width)-.5;context.strokeStyle='#e65c15';context.lineWidth=2/s;context.strokeRect(x-.5,y-.5,1,1);context.beginPath();context.arc(x,y,7/s,0,Math.PI*2);context.moveTo(x-12/s,y);context.lineTo(x+12/s,y);context.moveTo(x,y-12/s);context.lineTo(x,y+12/s);context.stroke();}context.restore();
  };const resize=new ResizeObserver(paint);resize.observe(canvas);paint();return()=>resize.disconnect();
 },[data,index,selected,view]);
 return <canvas ref={ref} aria-label={names[index]+'交互地图'} style={{width:'100%',height:'100%',display:'block',touchAction:'none',cursor:'crosshair'}} onContextMenu={e=>e.preventDefault()}
 onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,view,moved:false};}}
 onPointerMove={e=>{const start=drag.current;if(!start)return;const dx=e.clientX-start.x,dy=e.clientY-start.y;if(Math.hypot(dx,dy)>4)start.moved=true;if(start.moved){const s=transform.current.s;onView({...start.view,x:start.view.x-dx/(data.width*s),y:start.view.y-dy/(data.height*s)});}}}
 onPointerUp={e=>{const start=drag.current;drag.current=null;if(!start||start.moved)return;const rect=e.currentTarget.getBoundingClientRect(),t=transform.current,x=Math.floor((e.clientX-rect.left-t.x)/t.s),y=data.height-1-Math.floor((e.clientY-rect.top-t.y)/t.s);if(x>=0&&y>=0&&x<data.width&&y<data.height)onSelect(y*data.width+x);}}
 onPointerCancel={()=>{drag.current=null;}}
 onWheel={e=>{const zoom=Math.max(.7,Math.min(12,view.zoom*Math.exp(-e.deltaY*.001)));onView({...view,zoom});}}/>;
}
function Evidence({loaded,cell,mode,focus}:{loaded:Loaded;cell:Cell|undefined;mode:string;focus:number}){
 const host=useRef<HTMLDivElement>(null),update=useRef<(c:Cell|undefined,m:string)=>void>(()=>{}),refocus=useRef(()=>{});
 useEffect(()=>{
  if(!host.current)return;const element=host.current,scene=new THREE.Scene();scene.background=new THREE.Color('#f5f3f7');
  const camera=new THREE.PerspectiveCamera(45,1,.005,200);camera.up.set(0,0,1);let renderer:THREE.WebGLRenderer;
  try{renderer=new THREE.WebGLRenderer({antialias:true});}catch{element.textContent='无法创建三维视图';return;}
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));element.appendChild(renderer.domElement);renderer.domElement.draggable=false;renderer.domElement.addEventListener('dragstart',e=>e.preventDefault());
  const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;
  const material=new THREE.PointsMaterial({size:2,sizeAttenuation:false,color:'#b1aab9',transparent:true,opacity:.5});const cloud=new THREE.Points(new THREE.BufferGeometry(),material);scene.add(cloud);
  const dots=new THREE.Points(new THREE.BufferGeometry(),new THREE.PointsMaterial({size:5,sizeAttenuation:false,vertexColors:true}));scene.add(dots);

  let current:Cell|undefined,currentMode='local';
  const fit=()=>{if(current&&currentMode!=='field'&&currentMode!=='cleaned'){const x=loaded.meta.origin[0]+(current.x+.5)*loaded.meta.resolution,y=loaded.meta.origin[1]+(current.y+.5)*loaded.meta.resolution;let z=0;for(let i=0;i<current.count;i++)z+=loaded.patches[(current.offset+i)*5+2];z/=Math.max(1,current.count);controls.target.set(x,y,z);camera.position.set(x+.85,y-1.05,z+.85);}else{controls.target.set(0,0,0);camera.position.set(9,-11,10);}controls.update();};refocus.current=fit;
  update.current=(c,m)=>{current=c;currentMode=m;
   let positions=loaded.cloud;
   if(m!=='field'&&m!=='cleaned'&&c){const x=loaded.meta.origin[0]+(c.x+.5)*loaded.meta.resolution,y=loaded.meta.origin[1]+(c.y+.5)*loaded.meta.resolution,local:number[]=[];for(let i=0;i<loaded.cloud.length;i+=3)if(Math.hypot(loaded.cloud[i]-x,loaded.cloud[i+1]-y)<=.45)local.push(loaded.cloud[i],loaded.cloud[i+1],loaded.cloud[i+2]);positions=new Float32Array(local);}
   const visible:number[]=[],cloudColors:number[]=[];
   for(let i=0;i<positions.length;i+=3){const x=Math.floor((positions[i]-loaded.meta.origin[0])/loaded.meta.resolution),y=Math.floor((positions[i+1]-loaded.meta.origin[1])/loaded.meta.resolution),inside=x>=0&&y>=0&&x<loaded.meta.width&&y<loaded.meta.height,index=y*loaded.meta.width+x,keep=inside&&loaded.meta.model[index]===100;if(m==='cleaned'&&!keep)continue;visible.push(positions[i],positions[i+1],positions[i+2]);const real=inside&&loaded.meta.geometry[index]===100,color=new THREE.Color(m==='reference'?(real?'#6750a4':'#d9621d'):(m==='field'||m==='cleaned')?(keep?'#6750a4':'#d9621d'):'#b1aab9');cloudColors.push(color.r,color.g,color.b);}
   material.color.set('#ffffff');material.vertexColors=true;material.opacity=m==='local'?.35:.85;
   cloud.geometry.dispose();cloud.geometry=new THREE.BufferGeometry();cloud.geometry.setAttribute('position',new THREE.Float32BufferAttribute(visible,3));cloud.geometry.setAttribute('color',new THREE.Float32BufferAttribute(cloudColors,3));
   const xyz:number[]=[],colors:number[]=[];
   if(c)for(let i=0;i<c.count;i++){const offset=(c.offset+i)*5,color=new THREE.Color(),x=Math.floor((loaded.patches[offset]-loaded.meta.origin[0])/loaded.meta.resolution),y=Math.floor((loaded.patches[offset+1]-loaded.meta.origin[1])/loaded.meta.resolution),inside=x>=0&&y>=0&&x<loaded.meta.width&&y<loaded.meta.height,keep=inside&&loaded.meta.model[y*loaded.meta.width+x]===100;if(m==='cleaned'&&!keep)continue;const real=loaded.patches[offset+3]>0;if(m==='reference')color.set(real?'#6750a4':'#db621d');else color.set(keep?'#6750a4':'#db621d');xyz.push(...loaded.patches.subarray(offset,offset+3));colors.push(color.r,color.g,color.b);}
   dots.geometry.dispose();dots.geometry=new THREE.BufferGeometry();dots.geometry.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));dots.geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
   fit();
  };
  const resize=new ResizeObserver(()=>{const w=element.clientWidth,h=element.clientHeight;if(w&&h){renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();}});resize.observe(element);let frame=0;const animate=()=>{frame=requestAnimationFrame(animate);controls.update();renderer.render(scene,camera);};animate();
  return()=>{cancelAnimationFrame(frame);resize.disconnect();controls.dispose();cloud.geometry.dispose();material.dispose();dots.geometry.dispose();dots.material.dispose();renderer.dispose();renderer.domElement.remove();update.current=()=>{};refocus.current=()=>{};};
 },[loaded]);
 useEffect(()=>{update.current(cell,mode);},[cell,mode,loaded]);useEffect(()=>{refocus.current();},[focus]);
 return <div ref={host} aria-label="候选三维证据" style={{width:'100%',height:'100%',minHeight:240}}/>;
}
const binaries = ['cloud.bin', 'patches.bin'].map(name => BASE+name);
export default function ObstacleExperiment(){
 return <DownloadGate urls={binaries} subject="避障实验"><LocalExperiment/></DownloadGate>;
}
function LocalExperiment(){
 const notify=useNotifications(),request=useRef<AbortController|null>(null),busy=useRef(false);
 const [density,setDensity]=useState(40),[running,setRunning]=useState(false),[requestMs,setRequestMs]=useState<number|null>(null);
 const [loaded,setLoaded]=useState<Loaded|null>(null),[error,setError]=useState(''),[selected,setSelected]=useState(-1),[view,setView]=useState(INITIAL),[mode,setMode]=useState('local'),[focus,setFocus]=useState(0);
 useEffect(()=>{const abort=new AbortController();void(async()=>{try{const fetchPart=async(name:string)=>{const r=await resourceResponse(BASE+name,{signal:abort.signal});if(!r.ok)throw Error('实验数据加载失败');return r;};const [meta,cloud,patches]=await Promise.all([(async()=>await(await fetchPart('view.json')).json())(),loadBinary(binaries[0],data=>data,async()=> (await fetchPart('cloud.bin')).arrayBuffer()),loadBinary(binaries[1],data=>data,async()=> (await fetchPart('patches.bin')).arrayBuffer())]);if(!abort.signal.aborted){setLoaded({meta,cloud:new Float32Array(cloud),patches:new Float32Array(patches)});const preferred=meta.cells.find((c:Cell)=>!c.reference_obstacle&&meta.model[c.y*meta.width+c.x]===0)||meta.cells[0];if(preferred)setSelected(preferred.y*meta.width+preferred.x);}}catch(e){if(!abort.signal.aborted)setError(String(e));}})();return()=>abort.abort();},[]);
 useEffect(()=>()=>{const active=request.current;request.current=null;active?.abort();},[]);
 async function simulate(nextDensity:number,newRandom=false){
  if(busy.current||!loaded)return;
  if(!validNoiseDensity(nextDensity)){notify('噪点密度须在 0 至 200 点/平方米之间','error');return;}
  const seed=newRandom?crypto.getRandomValues(new Uint32Array(1))[0]:loaded.meta.generation?.seed??9811;
  const started=performance.now(),abort=new AbortController();request.current=abort;busy.current=true;setRunning(true);
  // Allow the server's 90 s cold start plus time to receive the point cloud.
  const deadline=setTimeout(()=>abort.abort(),110_000);
  try{const response=await resourceResponse('/api/v1/experiments/obstacles/simulate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({density:nextDensity,seed}),signal:abort.signal});
   if(!response.ok){const error=await response.json().catch(()=>({message:'推演请求失败'}));throw Error(error.message||'推演请求失败');}
   const result=decodeSimulation(await response.arrayBuffer());if(!abort.signal.aborted){setLoaded(result);setDensity(nextDensity);setRequestMs(performance.now()-started);}
  }catch(e){if(!abort.signal.aborted)notify(e instanceof Error?e.message:'推演失败','error');else if(request.current===abort)notify('推演已超时，请重试','error');}
  finally{clearTimeout(deadline);if(request.current===abort){busy.current=false;setRunning(false);request.current=null;}}
 }
 const cell=useMemo(()=>loaded?.meta.cells.find(c=>c.y*loaded.meta.width+c.x===selected),[loaded,selected]);
 const data=loaded?.meta,x=selected>=0&&data?selected%data.width:0,y=selected>=0&&data?Math.floor(selected/data.width):0;

 return <Stack sx={{height:'100dvh',minHeight:700,bgcolor:'background.default'}}>
  <Stack direction="row" spacing={2} sx={{height:64,flexShrink:0,alignItems:'center',px:2,borderBottom:1,borderColor:'divider'}}><Tooltip title="返回项目"><IconButton aria-label="返回项目" href="/projects"><ArrowLeft/></IconButton></Tooltip><Typography sx={{fontWeight:600}}>障碍图实验</Typography><Chip size="small" variant="outlined" label={running?'推演中':loaded?.meta.generation?'交互推演':'初始样本'}/><Box sx={{flex:1}}/><Typography variant="body2" color="text.secondary">{data?.source}</Typography></Stack>
  {loaded&&<Stack direction="row" spacing={2} sx={{px:2,py:1.25,alignItems:'center',borderBottom:1,borderColor:'divider',minHeight:64,flexWrap:'wrap',rowGap:1}}>
   <Typography variant="body2">噪点密度</Typography><Slider aria-label="噪点密度" min={0} max={200} step={1} value={density} disabled={running} onChange={(_,v)=>setDensity(v as number)} onChangeCommitted={(_,v)=>void simulate(v as number)} sx={{width:180}}/>
   <TextField size="small" type="number" label="点/平方米" value={density} disabled={running} onChange={e=>setDensity(e.target.value===''?0:Number(e.target.value))} onBlur={()=>{if(!running)void simulate(density);}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.querySelector('input')?.blur();}} slotProps={{htmlInput:{min:0,max:200,step:1,'aria-label':'噪点密度数值'}}} sx={{width:130}}/>
   <Button variant="contained" disabled={running} onMouseDown={e=>e.preventDefault()} onClick={()=>void simulate(density,true)}>{running?'正在推演':'重新随机'}</Button>
   <Typography variant="caption" color="text.secondary">{loaded.meta.generation?`${loaded.meta.generation.noise_count.toLocaleString()} 个噪点 · 随机种子 ${loaded.meta.generation.seed} · 处理 ${loaded.meta.generation.elapsed_ms} ms${loaded.meta.generation.timings_ms?` · 模型前向 ${loaded.meta.generation.timings_ms.network.toFixed(0)} ms · 特征 ${loaded.meta.generation.timings_ms.features.toFixed(0)} ms`:''}${requestMs!==null?` · 请求 ${requestMs.toFixed(0)} ms`:''}`:`初始样本 ${loaded.meta.report?.injected_noise_points.toLocaleString()||'4200'} 个噪点`}{running?' · 当前显示上一次结果':''}</Typography>
  </Stack>}
  <LinearProgress aria-label="推演进度" sx={{height:3,flexShrink:0,visibility:running?'visible':'hidden'}}/>
  {!loaded?<Box sx={{flex:1,display:'grid',placeItems:'center'}}>{error?<Typography color="error">{error}</Typography>:<CircularProgress aria-label="加载实验数据"/>}</Box>:<>
   <Stack direction="row" spacing={1} sx={{px:2,py:1,alignItems:'center'}}><Typography variant="body2" color="text.secondary" sx={{flex:1}}>点击地图查看局部证据 · 拖动平移 · 滚轮缩放 · 三幅地图同步</Typography><Tooltip title="缩小"><IconButton aria-label="缩小地图" size="small" onClick={()=>setView(v=>({...v,zoom:Math.max(.7,v.zoom/1.4)}))}><Minus size={18}/></IconButton></Tooltip><Tooltip title="放大"><IconButton aria-label="放大地图" size="small" onClick={()=>setView(v=>({...v,zoom:Math.min(12,v.zoom*1.4)}))}><Plus size={18}/></IconButton></Tooltip><Tooltip title="适应场地"><IconButton aria-label="适应场地" size="small" onClick={()=>setView(INITIAL)}><RotateCcw size={18}/></IconButton></Tooltip></Stack>
   <Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:1.5,px:2,height:'40%',minHeight:250}}>{names.map((name,index)=><Stack key={name} sx={{border:1,borderColor:'divider',borderRadius:'8px',overflow:'hidden',minWidth:0}}><Stack direction="row" sx={{px:1.5,py:1,alignItems:'center',bgcolor:'#fff',borderBottom:1,borderColor:'divider'}}><Typography variant="subtitle2" sx={{flex:1}}>{name}</Typography><Typography variant="caption" color="text.secondary">{(index===0?loaded.meta.geometry:index===1?loaded.meta.hits:loaded.meta.model).filter(v=>v===100).length} 格</Typography></Stack><Box sx={{flex:1,minHeight:0}}><Raster data={loaded.meta} index={index} selected={selected} onSelect={setSelected} view={view} onView={setView}/></Box></Stack>)}</Box>
   <Box sx={{px:2,py:1,display:'flex',gap:2,alignItems:'center'}}>{[['#6750a4','原有障碍区域'],['#d9621d','原有区域之外的候选'],['#ffffff','无绘制区域']].map(([color,label])=><Stack key={label} direction="row" spacing={.75} sx={{alignItems:"center"}}><Box sx={{width:12,height:12,bgcolor:color,border:'1px solid #bcb7c3',borderRadius:'2px'}}/><Typography variant="caption">{label}</Typography></Stack>)}<Typography variant="caption" color="text.secondary">颜色对照使用已知干净参考，仅用于实验检查</Typography></Box>
   <Box sx={{display:'grid',gridTemplateColumns:'minmax(0,1fr) 300px',gap:1.5,px:2,pb:1.5,flex:1,minHeight:280}}>
    <Stack sx={{border:1,borderColor:'divider',borderRadius:'8px',overflow:'hidden'}}><Stack direction="row" sx={{px:1.5,py:.5,alignItems:'center',bgcolor:'#fff',borderBottom:1,borderColor:'divider'}}><Typography variant="subtitle2" sx={{flex:1}}>三维候选证据</Typography><ToggleButtonGroup exclusive size="small" value={mode} onChange={(_,v)=>v&&setMode(v)}><ToggleButton value="local">局部</ToggleButton><ToggleButton value="field">完整场地</ToggleButton><ToggleButton value="cleaned">去噪点云</ToggleButton><ToggleButton value="reference">参考标签</ToggleButton></ToggleButtonGroup><Tooltip title="聚焦"><IconButton aria-label="聚焦三维证据" onClick={()=>setFocus(v=>v+1)}><Focus size={18}/></IconButton></Tooltip></Stack><Box sx={{flex:1,minHeight:0}}><Evidence loaded={loaded} cell={cell} mode={mode} focus={focus}/></Box></Stack>
    <Stack spacing={1.5} sx={{p:2,border:1,borderColor:'divider',borderRadius:'8px',overflowY:'auto',bgcolor:'#fff'}}><Typography variant="subtitle2">选中区域</Typography><Typography variant="body2">{(loaded.meta.origin[0]+(x+.5)*loaded.meta.resolution).toFixed(2)} 米，{(loaded.meta.origin[1]+(y+.5)*loaded.meta.resolution).toFixed(2)} 米</Typography>{cell?<>
     <Typography variant="body2">干净参考：{loaded.meta.geometry[selected]===100?'原有障碍':'原本无障碍'}</Typography><Typography variant="body2">模型：{status(loaded.meta.model[selected])}</Typography><Typography variant="body2">局部含噪证据：{cell.evidence_count} 点</Typography><Typography variant="body2">候选采样：{cell.count} 点</Typography><Typography variant="body2">区域保留得分：{cell.keep_score.toFixed(3)}</Typography><Typography variant="body2">判定阈值：{loaded.meta.threshold}</Typography><Typography variant="body2">格内原始点：{cell.central_count}</Typography><Typography variant="caption" color="text.secondary">紫色：点所属区域被保留；橙色：点所属区域被剔除。参考标签模式按干净区域标色，内部噪点随原有区域保留。去噪点云只显示模型保留的区域。</Typography></>:<Typography variant="body2" color="text.secondary">此处没有二维候选，不执行三维验证。</Typography>}</Stack>
   </Box><Typography variant="caption" color="text.secondary" sx={{px:2,pb:1}}>区域监督 · 原场地网格加随机噪点，非实时雷达 · 模型不读取干净参考，不拟合局部地面，不判断通行性</Typography>
  </>}
 </Stack>;
}

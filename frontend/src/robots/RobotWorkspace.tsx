import {downloads} from '../downloads/library';
import {robotKey} from './robot-definition';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {AppBar,Box,Button,Card,CardActionArea,Chip,LinearProgress,Toolbar,Typography} from '@mui/material';
import {Layers,Plus,RefreshCw} from 'lucide-react';
import {lazy,Suspense} from 'react';
import RobotLibraryMenu from './RobotLibraryMenu';
import RobotPreview from './RobotPreview';
import {captureRobotPreview} from './robot-preview-frame';
import {useNotifications} from '../ui/notifications';
import type {Definition,DeviceModel} from '../api';
interface Props {
 robots:Definition[];models:DeviceModel[];selected:string|null;
 onOpen:(id:string)=>void;onBack:()=>void;onRefresh:()=>void;
 category:string;onCategoryChange:(category:string)=>void;
 navigation:ReactNode;expanded:boolean;connected:boolean;busy:boolean;
}

// Prepare the actual detail renderer behind the directory, then reveal the same tree.
const RobotDetails=lazy(()=>import('./RobotDetails'));
export default function RobotWorkspace(props:Props){
 const notify=useNotifications();
 const [assembly,setAssembly]=useState<string|null>(null);
 useEffect(()=>{
  if(assembly&&!props.selected&&props.robots.some(r=>robotKey(r)===assembly)){
   props.onCategoryChange('interface');props.onOpen(assembly);
  }
 },[assembly,props.selected,props.robots,props.onCategoryChange,props.onOpen]);
 const [opening,setOpening]=useState<string|null>(null);
 const openingRef=useRef(opening);openingRef.current=opening;
 const [retained,setRetained]=useState<{id:string;left:number;top:number;width:number;height:number}|null>(null);
 useEffect(()=>{const retain=(event:Event)=>{const detail=(event as CustomEvent<{id:string;active:boolean}>).detail;const rect=stage.current?.getBoundingClientRect();setRetained(detail.active&&rect?{id:detail.id,left:rect.left,top:rect.top,width:rect.width,height:rect.height}:null);};document.addEventListener('robot-motion-retain',retain);return()=>document.removeEventListener('robot-motion-retain',retain);},[]);
 const [preparedKeys,setPreparedKeys]=useState<string[]>([]);
 const preview=!downloads.enabled && props.robots.find(r=>r.visual&&!preparedKeys.includes(robotKey(r)));
 const id=props.selected||opening||retained?.id||(preview?robotKey(preview):null);
 const definition=props.robots.find(r=>robotKey(r)===id);
 const current=useRef(props);current.current=props;
 const stage=useRef<HTMLDivElement>(null);
 const ready=useCallback(()=>{
  if(!id)return;
  const canvas=stage.current?.querySelector<HTMLCanvasElement>('canvas[data-ready="true"]');
  if(canvas)captureRobotPreview(id,canvas);
  const pending=openingRef.current;
  setPreparedKeys(keys=>keys.includes(id)?keys:[...keys,id]);
  if(pending===id&&!current.current.selected)current.current.onOpen(pending);
 },[id]);
 useEffect(()=>{if(opening===id&&stage.current?.querySelector('canvas[data-ready="true"]')){const tick=requestAnimationFrame(ready);return()=>cancelAnimationFrame(tick);}},[opening,id,ready]);
 const failed=useCallback((message:string)=>{if(id)setPreparedKeys(keys=>keys.includes(id)?keys:[...keys,id]);if(openingRef.current&&!current.current.selected){openingRef.current=null;setOpening(null);notify('机器人加载失败：'+message,'error');}},[notify,id]);
 useEffect(()=>{if(props.selected){openingRef.current=null;setOpening(null);}},[props.selected]);
 const robots=props.robots.filter((r,i,all)=>all.findIndex(other=>robotKey(other)===robotKey(r))===i).sort((a,b)=>Number(!!b.visual)-Number(!!a.visual));
 return <Box className={props.selected?undefined:'app-shell'} sx={props.selected?{display:'flex',height:'100dvh',overflow:'hidden'}:undefined}>
  {!props.selected&&<AppBar position="fixed" elevation={0} className="app-bar" sx={{width:`calc(100% - ${props.expanded?240:80}px)`,ml:props.expanded?'240px':'80px'}}><Toolbar><Layers size={24}/><Typography variant="h6" sx={{ml:1.5,flexGrow:1}}>GKD Arena</Typography><Chip size="small" label={props.connected?'已连接':'未连接'} color={props.connected?'success':'default'}/></Toolbar></AppBar>}
  {props.navigation}
  <Box component="main" className={props.selected?undefined:'main-content'} sx={props.selected?{height:'100dvh',flex:1,minWidth:0,display:'flex',flexDirection:'column',overflow:'hidden'}:undefined}>
   {!props.selected&&<RobotLibraryMenu onAssembly={setAssembly} robots={robots} busy={props.busy} onRefresh={props.onRefresh}>{(context,newRobot)=><><Toolbar/><Box className="page-content" onContextMenu={e=>context(e,null)}>
    <Box sx={{display:'flex',justifyContent:'flex-end',gap:1,mb:2}}><Button variant="outlined" startIcon={<Plus size={17}/>} disabled={props.busy} onClick={newRobot}>新建机器人</Button><Button variant="outlined" startIcon={<RefreshCw size={17}/>} disabled={props.busy} onClick={props.onRefresh}>刷新</Button></Box>
    <Box className="card-grid" sx={{gridTemplateColumns:'repeat(auto-fill, minmax(min(100%, 340px), 1fr))'}}>
     {robots.map(r=>{const key=robotKey(r),loading=opening===key;return <Card key={key} onContextMenu={e=>context(e,key)} elevation={0} sx={{border:0,position:'relative'}}>
      <CardActionArea aria-busy={loading} onClick={()=>{if(opening!==key)setOpening(key);}}><RobotPreview name={r.definition_id} version={r.version} visual={r.visual}/></CardActionArea>
      {loading&&<LinearProgress aria-label={'正在加载 '+r.definition_id} sx={{position:'absolute',top:0,left:0,right:0,zIndex:1,height:3}}/>}
     </Card>;})}
    </Box>
   </Box></>}</RobotLibraryMenu>}
   <Box ref={stage} key="robot-detail-stage" aria-hidden={!props.selected||undefined} data-robot-preparing={!props.selected&&!!opening?true:undefined} sx={props.selected?{flex:1,minHeight:0,overflow:'auto'}:{position:'fixed',top:0,left:80,right:0,height:'100dvh',visibility:'hidden',opacity:0,pointerEvents:'none',overflow:'hidden',...(retained?{left:retained.left,top:retained.top,width:retained.width,height:retained.height,right:'auto'}:{})}}>
    {definition&&<Suspense fallback={<LinearProgress aria-label="正在加载编辑器"/>}><RobotDetails assembling={!!assembly&&assembly===id} finishAssembly={()=>setAssembly(null)} active={!!props.selected} key={id} definition={definition} category={props.category} onCategoryChange={props.onCategoryChange} deviceModels={props.models} onBack={()=>{setAssembly(null);props.onBack();}} onProgramsSaved={props.onRefresh} onModelReady={ready} onModelError={failed} onDefer={opening&&!props.selected?()=>setOpening(null):undefined}/></Suspense>}
   </Box>
  </Box>
 </Box>;
}

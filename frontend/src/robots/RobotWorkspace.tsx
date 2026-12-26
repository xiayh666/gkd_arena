import {CardMenuTrigger} from '../ui/menu-trigger';
import {DownloadService} from '../downloads/library';
import {useServices} from '../ui/Application';
import {robotKey} from './robot-definition';
import {lazy,useCallback,useEffect,useState,type ReactNode} from 'react';
import {AppBar,Box,Button,Card,CardActionArea,Chip,Toolbar,Typography} from '@mui/material';
import {Layers,Plus,RefreshCw} from 'lucide-react';
import {CardProgress,PreparedView} from '../ui/PreparedView';
import {usePreparedView} from '../ui/usePreparedView';
import {modelView,useModelStage} from '../models/useModelStage';
import RobotLibraryMenu from './RobotLibraryMenu';
import RobotPreview from './RobotPreview';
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
 const downloads = useServices().read(DownloadService);
 const [assembly,setAssembly]=useState<string|null>(null);
 const [created,setCreated]=useState<string|null>(null);
 const [preparedKeys,setPreparedKeys]=useState<string[]>([]);
 const preview=!downloads.enabled && props.robots.find(r=>r.visual&&!preparedKeys.includes(robotKey(r)));
 const view=usePreparedView({
  selected:props.selected, plan:modelView, onOpen:props.onOpen, onBack:props.onBack,
  onError:message=>notify('机器人加载失败：'+message,'error'),
 });
 const {id,stage,retained,ready,preparation}=useModelStage(view,undefined,preview?robotKey(preview):null);
 const definition=props.robots.find(r=>robotKey(r)===id);
 const markPreview=useCallback(()=>{
  if(id)setPreparedKeys(keys=>keys.includes(id)?keys:[...keys,id]);
 },[id]);
 const modelReady=useCallback(()=>{markPreview();ready();},[markPreview,ready]);
 const failed=useCallback((message:string)=>{
  markPreview();
  preparation?.onLoadError(message);
 },[markPreview,preparation]);
 useEffect(()=>{
  if(created&&!props.selected&&props.robots.some(r=>robotKey(r)===created)){
   setCreated(null);setAssembly(created);props.onCategoryChange('interface');view.open(created);
  }
 },[created,props.selected,props.robots,props.onCategoryChange,view.open]);
 const robots=props.robots.filter((r,i,all)=>all.findIndex(other=>robotKey(other)===robotKey(r))===i).sort((a,b)=>Number(!!b.visual)-Number(!!a.visual));
 return <Box className={props.selected?undefined:'app-shell'} sx={props.selected?{display:'flex',height:'100dvh',overflow:'hidden'}:undefined}>
  {!props.selected&&<AppBar position="fixed" elevation={0} className="app-bar" sx={{width:`calc(100% - ${props.expanded?240:80}px)`,ml:props.expanded?'240px':'80px'}}><Toolbar><Layers size={24}/><Typography variant="h6" sx={{ml:1.5,flexGrow:1}}>GKD Arena</Typography><Chip size="small" label={props.connected?'已连接':'未连接'} color={props.connected?'success':'default'}/></Toolbar></AppBar>}
  {props.navigation}
  <Box component="main" className={props.selected?undefined:'main-content'} sx={props.selected?{height:'100dvh',flex:1,minWidth:0,display:'flex',flexDirection:'column',overflow:'hidden'}:undefined}>
   {!props.selected&&<RobotLibraryMenu onAssembly={setCreated} robots={robots} busy={props.busy}>{(context,newRobot)=><><Toolbar/><Box className="page-content" onContextMenu={e=>context(e,null)}>
    <Box sx={{display:'flex',justifyContent:'flex-end',gap:1,mb:2}}><Button variant="outlined" startIcon={<Plus size={17}/>} disabled={props.busy} onClick={newRobot}>新建机器人</Button><Button variant="outlined" startIcon={<RefreshCw size={17}/>} disabled={props.busy} onClick={props.onRefresh}>刷新</Button></Box>
    <Box className="card-grid" sx={{gridTemplateColumns:'repeat(auto-fill, minmax(min(100%, 340px), 1fr))'}}>
     {robots.map(r=>{const key=robotKey(r),loading=view.opening===key;return <Card key={key} onContextMenu={e=>context(e,key)} elevation={0} sx={{border:0,position:'relative'}}>
      <CardActionArea aria-busy={loading} onClick={()=>{setCreated(null);setAssembly(null);view.open(key);}}><RobotPreview name={r.definition_id} version={r.version} visual={r.visual}/></CardActionArea>
      <CardMenuTrigger label="管理机器人" target={key} onClick={event=>context(event,key)}/>
      {loading&&<CardProgress label={'正在加载 '+r.definition_id}/>}
     </Card>;})}
    </Box>
   </Box></>}</RobotLibraryMenu>}
   <PreparedView view={view} label="机器人" stageRef={stage} retained={retained}
     data-robot-preparing={!!view.opening||undefined}>
    {definition&&<RobotDetails key={id} definition={definition} active={view.visible}
      assembling={!!assembly&&assembly===id} finishAssembly={()=>setAssembly(null)}
      category={props.category} onCategoryChange={props.onCategoryChange} deviceModels={props.models}
      onBack={()=>{setAssembly(null);props.onBack();}}
      onModelReady={modelReady} onModelError={failed} onDefer={preparation?.onDefer}/>}
   </PreparedView>
  </Box>
 </Box>;
}

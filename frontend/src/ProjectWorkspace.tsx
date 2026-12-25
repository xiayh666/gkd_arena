import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {AppBar,Box,Button,Card,CardActionArea,CardContent,Chip,LinearProgress,Toolbar,Typography} from '@mui/material';
import {FolderOpen,Layers,RefreshCw} from 'lucide-react';
import ProjectEditor,{type ProjectEditorProps} from './ProjectEditor';
import {phase} from './api';
import {useNotifications} from './notifications';
interface Props extends Omit<ProjectEditorProps,'onReady'|'onLoadError'|'onExit'> {
 selected:boolean;projectId:string;sceneCount:number;available:boolean;
 projects?:{id:string}[];onSelectProject?:(id:string)=>Promise<void>;onOpen:()=>void;onBack:()=>void;navigation:ReactNode;expanded:boolean;busy:boolean;
}
export default function ProjectWorkspace(props:Props){
 const [opening,setOpening]=useState(false),[prepared,setPrepared]=useState(false);const notify=useNotifications();
 const current=useRef(props);current.current=props;const pending=useRef(opening);pending.current=opening;
 const ready=useCallback(()=>{setPrepared(true);if(pending.current&&!current.current.selected)current.current.onOpen();},[]);
 const failed=useCallback((message:string)=>{if(pending.current&&!current.current.selected){pending.current=false;setOpening(false);notify('项目加载失败：'+message,'error');}},[notify]);
 useEffect(()=>{if(props.selected){pending.current=false;setOpening(false);}},[props.selected]);
 return <Box className={props.selected?undefined:'app-shell'} sx={props.selected?{display:'flex',height:'100dvh',overflow:'hidden'}:undefined}>
  {!props.selected&&<AppBar position="fixed" elevation={0} className="app-bar" sx={{width:`calc(100% - ${props.expanded?240:80}px)`,ml:props.expanded?'240px':'80px'}}><Toolbar><Layers size={24}/><Typography variant="h6" sx={{ml:1.5,flexGrow:1}}>GKD Arena</Typography><Chip size="small" label={props.connected?'已连接':'未连接'} color={props.connected?'success':'default'}/></Toolbar></AppBar>}
  {props.navigation}
  <Box component="main" className={props.selected?'editor-fullscreen':'main-content'} sx={props.selected?{flex:1,minWidth:0}:undefined}>
   {!props.selected&&<><Toolbar/><Box className="page-content">
    <Box sx={{display:'flex',justifyContent:'flex-end',mb:2}}><Button variant="outlined" startIcon={<RefreshCw size={17}/>} disabled={props.busy} onClick={props.onRefresh}>刷新</Button></Box>
    <Box className="card-grid">{(props.projects?.length?props.projects:[{id:props.projectId}]).map(project=><Card key={project.id} variant="outlined" sx={{position:'relative'}}><CardActionArea disabled={!props.available||props.busy} aria-busy={opening&&project.id===props.projectId} onClick={()=>{if(project.id===props.projectId)setOpening(true);else void props.onSelectProject?.(project.id);}}><CardContent><FolderOpen size={28}/><Typography component="h2" variant="h6" sx={{mt:2}}>{project.id}</Typography>{project.id===props.projectId&&<><Typography variant="body2" color="text.secondary" sx={{my:1}}>{props.sceneCount} 个场景</Typography><Chip size="small" label={phase[props.scene.phase]||props.scene.phase}/></>}</CardContent></CardActionArea>
     {opening&&project.id===props.projectId&&<LinearProgress aria-label={'正在加载项目 '+props.projectId} sx={{position:'absolute',top:0,left:0,right:0,zIndex:1,height:3}}/>}
    </Card>)}</Box>
   </Box></>}
   <Box key="project-detail-stage" className="editor-fullscreen" aria-hidden={!props.selected||undefined} data-project-preparing={!props.selected&&opening?true:undefined} sx={props.selected?{height:'100%',minHeight:0}:{position:'fixed',top:0,left:80,right:0,height:'100dvh',visibility:'hidden',opacity:0,pointerEvents:'none',overflow:'hidden'}}>
    {(props.selected||opening)&&props.available&&<ProjectEditor scene={props.scene} catalog={props.catalog} disabled={props.disabled||!prepared} operate={props.operate} runtimePanel={props.runtimePanel} onExit={props.onBack} onRefresh={props.onRefresh} connected={props.connected} onReady={ready} onLoadError={failed}/>}
    {props.selected&&!props.available&&<LinearProgress aria-label="正在加载项目"/>}
   </Box>
  </Box>
 </Box>;
}

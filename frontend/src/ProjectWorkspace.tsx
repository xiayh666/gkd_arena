import {type ReactNode} from 'react';
import {AppBar,Box,Button,Card,CardActionArea,CardContent,Chip,LinearProgress,Toolbar,Typography} from '@mui/material';
import {FolderOpen,Layers,RefreshCw} from 'lucide-react';
import {lazy,Suspense} from 'react';
import type {ProjectEditorProps} from './ProjectEditor';
interface Props extends Omit<ProjectEditorProps,'onReady'|'onLoadError'|'onExit'> {
 selected:boolean;projectId:string;available:boolean;
 projects?:{id:string}[];onOpen:(id:string)=>void;onBack:()=>void;navigation:ReactNode;expanded:boolean;busy:boolean;
}
const ProjectEditor=lazy(()=>import('./ProjectEditor'));
export default function ProjectWorkspace(props:Props){
 return <Box className={props.selected?undefined:'app-shell'} sx={props.selected?{display:'flex',height:'100dvh',overflow:'hidden'}:undefined}>
  {!props.selected&&<AppBar position="fixed" elevation={0} className="app-bar" sx={{width:`calc(100% - ${props.expanded?240:80}px)`,ml:props.expanded?'240px':'80px'}}><Toolbar><Layers size={24}/><Typography variant="h6" sx={{ml:1.5,flexGrow:1}}>GKD Arena</Typography><Chip size="small" label={props.connected?'已连接':'未连接'} color={props.connected?'success':'default'}/></Toolbar></AppBar>}
  {props.navigation}
  <Box component="main" className={props.selected?'editor-fullscreen':'main-content'} sx={props.selected?{flex:1,minWidth:0}:undefined}>
   {!props.selected&&<><Toolbar/><Box className="page-content">
    <Box sx={{display:'flex',justifyContent:'flex-end',mb:2}}><Button variant="outlined" startIcon={<RefreshCw size={17}/>} disabled={props.busy} onClick={props.onRefresh}>刷新</Button></Box>
    <Box className="card-grid">
     {(props.projects?.length ? props.projects : [{id:props.projectId}]).map(project=>{
      return <Card key={project.id} variant="outlined" sx={{position:'relative'}}>
       <CardActionArea disabled={!props.available||props.busy}
        sx={{display:'flex',height:'100%',alignItems:'flex-start',justifyContent:'flex-start'}}
        onClick={()=>props.onOpen(project.id)}>
        <CardContent>
         <FolderOpen size={28}/>
         <Typography component="h2" variant="h6" sx={{mt:2,overflowWrap:'anywhere'}}>{project.id}</Typography>
        </CardContent>
       </CardActionArea>
      </Card>;
     })}
    </Box>
   </Box></>}
   {props.selected&&props.available&&<Suspense fallback={<LinearProgress aria-label="正在加载编辑器"/>}>
     <ProjectEditor browserSimulation={props.browserSimulation} onSimulationChange={props.onSimulationChange} openExperiment={props.openExperiment} projectId={props.projectId} scene={props.scene} catalog={props.catalog} disabled={props.disabled}
       operate={props.operate} onExit={props.onBack} onRefresh={props.onRefresh} connected={props.connected}/>
   </Suspense>}
   {props.selected&&!props.available&&<LinearProgress aria-label="正在加载项目"/>}
  </Box>
 </Box>;
}

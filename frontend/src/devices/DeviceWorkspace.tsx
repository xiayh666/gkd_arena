import type {ReactNode} from 'react';
import {AppBar,Box,Chip,Toolbar,Typography} from '@mui/material';
import {Layers} from 'lucide-react';
import DeviceLibrary from './DeviceLibrary';
import type {DeviceModel} from '../api';
interface Props {models:DeviceModel[];selected:string|null;onSelect:(name:string|null)=>void;onModelsChanged:(models:DeviceModel[])=>void;navigation:ReactNode;expanded:boolean;connected:boolean}
export default function DeviceWorkspace(props:Props){
 return <Box className={props.selected?undefined:'app-shell'} sx={props.selected?{display:'flex',height:'100dvh',overflow:'hidden'}:undefined}>
  {!props.selected&&<AppBar position="fixed" elevation={0} className="app-bar" sx={{width:`calc(100% - ${props.expanded?240:80}px)`,ml:props.expanded?'240px':'80px'}}><Toolbar><Layers size={24}/><Typography variant="h6" sx={{ml:1.5,flexGrow:1}}>GKD Arena</Typography><Chip size="small" label={props.connected?'已连接':'未连接'} color={props.connected?'success':'default'}/></Toolbar></AppBar>}
  {props.navigation}
  <Box component="main" className={props.selected?undefined:'main-content'} sx={props.selected?{height:'100dvh',flex:1,minWidth:0,display:'flex',flexDirection:'column',overflow:'hidden'}:{display:'flex',flexDirection:'column',height:'100dvh'}}>
   {!props.selected&&<Toolbar/>}
   <DeviceLibrary models={props.models} selected={props.selected} onSelect={props.onSelect} onModelsChanged={props.onModelsChanged}/>
  </Box>
 </Box>;
}

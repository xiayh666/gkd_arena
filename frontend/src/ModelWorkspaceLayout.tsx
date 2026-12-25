import type {ReactNode} from 'react';
import {Box} from '@mui/material';
import {Layout,type Model} from 'flexlayout-react';
import 'flexlayout-react/style/light.css';
// Shared docking shell and the existing editor-dock Material theme.
export default function ModelWorkspaceLayout({model,onModelChange,panels,label}:{model:Model;onModelChange:(model:Model)=>void;panels:Record<string,ReactNode>;label:string}){
 return <Box className="editor-dock" aria-label={label} sx={{flex:1,minHeight:0,position:'relative'}}><Layout model={model} realtimeResize onModelChange={onModelChange} factory={node=>panels[node.getComponent()||'']}/></Box>;
}

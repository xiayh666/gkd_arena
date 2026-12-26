import {offlineEditor} from '../simulation/engine';
import {useState} from 'react';
import {Box,IconButton} from '@mui/material';
import {Actions,TabNode,type Model} from 'flexlayout-react';
import {Columns2,Gamepad2,Move3d,Menu,PanelTop,ScanLine,X} from 'lucide-react';
import EditorContextMenu,{type EditorMenuEntry} from '../projects/EditorContextMenu';
import {editorTabs,openEditorTab} from '../projects/editor-layout';
import {debugTools,isDebugTool} from './tools';
import type {DebugTools} from './useDebugTools';
import type {RobotEntity} from '../scene/scene-objects';

export function debugMenu(v:DebugTools,target?:RobotEntity,motor?:string):EditorMenuEntry{
  return {id:'debug',label:'调试',icon:<ScanLine size={19}/>,children:debugTools.filter(tool=>!offlineEditor||!tool.ssh).map(({id,label,Icon,ssh},index)=>({
    id,label,icon:<Icon size={18}/>,dividerBefore:index===2,
    action:()=>v.open(id,target,ssh?undefined:motor),
  }))};
}
export default function ProjectMenu({v,layout,extra=[],scene=true,openControl}:{openControl?:(tool:'remote'|'teaching')=>void;v:DebugTools;layout:Model;extra?:EditorMenuEntry[];scene?:boolean}){
  const [position,show]=useState<{top:number;left:number}|null>(null);
  const views=scene?Object.entries(editorTabs).filter(([id])=>id!=='remote'&&id!=='teaching').map(([id,label])=>({
    id,label,icon:<PanelTop size={18}/>,action:()=>openEditorTab(layout,id),
  })):[];
  const controls:EditorMenuEntry[] = openControl ? [
    {id:'remote',label:editorTabs.remote,icon:<Gamepad2 size={19}/>,action:()=>openControl('remote')},
    {id:'teaching',label:editorTabs.teaching,icon:<Move3d size={19}/>,action:()=>openControl('teaching')},
  ] : [];
  return <Box>
    <IconButton id="project-menu-trigger" aria-label="项目菜单" aria-haspopup="menu" aria-expanded={!!position}
      sx={{bgcolor:position?'action.selected':undefined}} onClick={event=>{
        const rect=event.currentTarget.getBoundingClientRect();show({left:rect.left,top:rect.bottom});
      }}><Menu size={20}/></IconButton>
    <EditorContextMenu position={position} label="项目菜单" onClose={()=>show(null)}
      entries={[{id:'view',label:'视图',icon:<Columns2 size={18}/>,children:[debugMenu(v),...views]},...controls,...extra]}/>
  </Box>;
}

export function useTabMenu(layout:Model){
  const [tab,choose]=useState<{id:string;top:number;left:number}|null>(null);
  const close=()=>{
    if(!tab)return;
    const node=layout.getNodeById(tab.id);
    if(node instanceof TabNode)layout.doAction(Actions.deleteTab(tab.id));
  };
  const context=(node:unknown,event:React.MouseEvent<HTMLElement>)=>{
    if(!(node instanceof TabNode))return;
    const id=node.getId();
    if(!isDebugTool(id)&&!Object.hasOwn(editorTabs,id))return;
    event.preventDefault();event.stopPropagation();
    choose({id,top:event.clientY,left:event.clientX});
  };
  const menu=<EditorContextMenu position={tab} label="面板操作" onClose={()=>choose(null)}
    entries={[{id:'close',label:'关闭',icon:<X size={18}/>,disabled:tab?.id==='viewport',action:close}]}/>;
  return {context,menu};
}

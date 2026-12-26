import {useState} from 'react';
import {Button} from '@mui/material';
import {Bot,Box,Plus,Circle,Cylinder,Shapes} from 'lucide-react';
import type {ObjectGeometry,Workspace} from '../api';
import EditorContextMenu, {type EditorMenuEntry} from '../projects/EditorContextMenu';

export function sceneCreationEntries(templates:Workspace['templates'],disabled:boolean,onRobot:(key:string)=>void,onObject:(geometry:ObjectGeometry)=>void):EditorMenuEntry[]{
 const groups=new Map<string,Workspace['templates']>();
 for(const template of templates.filter(t=>t.is_current!==false)){
  const key=template.definition_id+(template.version?' · '+template.version:'');
  groups.set(key,[...(groups.get(key)||[]),template]);
 }
 return [
  {id:'robots',label:'机器人',icon:<Bot size={18}/>,disabled:disabled||!groups.size,children:[...groups].map(([label,items])=>({id:label,label,icon:<Bot size={18}/>,children:items.map(t=>({id:t.key,label:t.variant_name||t.variant_id||'基础 PROTO',action:()=>onRobot(t.key)}))}))},
  {id:'objects',label:'物体',icon:<Shapes size={18}/>,disabled,children:[
   {id:'box',label:'箱体',icon:<Box size={18}/>,action:()=>onObject({kind:'box',size_m:[1,1,1]})},
   {id:'sphere',label:'球体',icon:<Circle size={18}/>,action:()=>onObject({kind:'sphere',radius_m:0.5})},
   {id:'cylinder',label:'圆柱',icon:<Cylinder size={18}/>,action:()=>onObject({kind:'cylinder',radius_m:0.5,height_m:1})},
  ]},
 ];
}
export default function SceneAddMenu({templates,disabled,onRobot,onObject}:{templates:Workspace['templates'];disabled:boolean;onRobot:(key:string)=>void;onObject:(geometry:ObjectGeometry)=>void}){
 const [position,setPosition]=useState<{left:number;top:number}|null>(null);
 return <><Button size="small" startIcon={<Plus size={18}/>} disabled={disabled} onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();setPosition({left:rect.left,top:rect.bottom});}}>添加</Button>
 <EditorContextMenu key={position?`${position.left}:${position.top}`:'closed'} label="添加场景内容" position={position} onClose={()=>setPosition(null)} entries={sceneCreationEntries(templates,disabled,onRobot,onObject)}/></>;
}

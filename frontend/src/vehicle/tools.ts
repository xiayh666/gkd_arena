import {Actions,DockLocation,Model,TabNode} from 'flexlayout-react';
import {Activity,Cable,SquareTerminal,Zap} from 'lucide-react';

export const debugTools=[
  {id:'debug-motors',label:'电机监测',Icon:Activity,ssh:false},
  {id:'debug-frames',label:'CAN 监视',Icon:Cable,ssh:false},
  {id:'debug-terminal',label:'SSH 终端',Icon:SquareTerminal,ssh:true},
  {id:'debug-actions',label:'快捷指令',Icon:Zap,ssh:true},
] as const;
export type DebugTool=typeof debugTools[number]['id'];
export function isDebugTool(value:string):value is DebugTool{return debugTools.some(t=>t.id===value);}
export function openDebugTool(layout:Model,id:DebugTool) {
  const existing=layout.getNodeById(id);
  const fallback=layout.getNodeById('viewport')??layout.getNodeById('project-home');
  const parent=existing?.getParent()??fallback?.getParent();
  if(!parent)return;
  const maximized=layout.getMaximizedTabset();
  if(maximized&&parent!==maximized)layout.doAction(Actions.maximizeToggle(maximized.getId()));
  if(!(existing instanceof TabNode))layout.doAction(Actions.addNode({
    type:'tab',id,component:id,name:debugTools.find(t=>t.id===id)!.label,enableClose:false,
  },parent.getId(),DockLocation.CENTER,-1,true));
  else layout.doAction(Actions.selectTab(id));
}

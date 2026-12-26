import {Model, type IJsonModel} from 'flexlayout-react';
import {loadModelWorkspaceLayout,saveModelWorkspaceLayout,resetModelWorkspaceLayout} from '../models/model-workspace-layout';
import {defaultLayout} from '../projects/editor-layout';
const storageKey='arena.robot.layout.v1';
const names={model:'机器人视图',modules:'模块',properties:'属性'};
const tab=(id:keyof typeof names)=>({type:'tab' as const,id,name:names[id],component:id});
export function loadRobotLayout():Model{
 const json:IJsonModel={global:defaultLayout().global,borders:[],layout:{type:'row',children:[
  {type:'tabset',weight:74,children:[tab('model')]},
  {type:'row',weight:26,children:[
   {type:'tabset',weight:35,children:[tab('modules')]},
   {type:'tabset',weight:65,children:[tab('properties')]},
  ]},
 ]}};
 return loadModelWorkspaceLayout(storageKey,json,names);
}
export function saveRobotLayout(model:Model){saveModelWorkspaceLayout(storageKey,model);}
export function resetRobotLayout():Model{resetModelWorkspaceLayout(storageKey);return loadRobotLayout();}

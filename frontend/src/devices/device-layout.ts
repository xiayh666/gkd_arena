import {type Model,type IJsonModel} from 'flexlayout-react';
import {defaultLayout} from '../projects/editor-layout';
import {loadModelWorkspaceLayout,saveModelWorkspaceLayout,resetModelWorkspaceLayout} from '../models/model-workspace-layout';
const key='arena.device.layout.v1';
const names={model:'电机视图',properties:'属性'};
const defaults:IJsonModel={global:defaultLayout().global,borders:[],layout:{type:'row',children:[{type:'tabset',weight:68,children:[{type:'tab',id:'model',component:'model',name:names.model}]},{type:'tabset',weight:32,children:[{type:'tab',id:'properties',component:'properties',name:names.properties}]}]}};
export function loadDeviceLayout(){return loadModelWorkspaceLayout(key,defaults,names);}
export function saveDeviceLayout(model:Model){saveModelWorkspaceLayout(key,model);}
export function resetDeviceLayout(){resetModelWorkspaceLayout(key);return loadDeviceLayout();}

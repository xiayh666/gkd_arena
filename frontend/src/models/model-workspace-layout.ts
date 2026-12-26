import {Actions,Model,type IJsonModel} from 'flexlayout-react';
export function loadModelWorkspaceLayout(key:string,defaults:IJsonModel,names:Record<string,string>):Model{
 try{const raw=localStorage.getItem(key);if(raw){const model=Model.fromJson(JSON.parse(raw)),ids:string[]=[];let valid=true;model.visitNodes(node=>{if(node.getType()==='tab'){ids.push(node.getId());if((node as any).getComponent()!==node.getId())valid=false;}});if(valid&&ids.length===Object.keys(names).length&&Object.keys(names).every(id=>ids.includes(id))){
   if(model.getNodeById('model'))model.doAction(Actions.updateNodeAttributes('model',{enableRenderOnDemand:false}));
   return model;
  }}}catch{/* Invalid preferences use the default layout. */}
 return Model.fromJson(defaults);
}
export function saveModelWorkspaceLayout(key:string,model:Model){try{localStorage.setItem(key,JSON.stringify(model.toJson()));}catch{/* Layout preferences stay local. */}}
export function resetModelWorkspaceLayout(key:string){try{localStorage.removeItem(key);}catch{}}

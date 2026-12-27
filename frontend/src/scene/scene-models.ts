import type {Catalog,VisualModel,Workspace} from '../api';
// Resolve the exact definition and immutable variant snapshot, including its preview revision.
export function sceneModels(templates:Workspace['templates'],catalog:Catalog|null):Record<string,VisualModel>{
 const result:Record<string,VisualModel>={};
 for(const template of templates){
  const definition=catalog?.robots.find(d=>d.definition_id===template.definition_id&&d.version===template.version&&
    (!template.model_revision || d.visual?.model_revision===template.model_revision));
  const visual=template.visual||definition?.visual;
  if(visual&&(!template.model_revision||template.model_revision===visual.model_revision))result[template.key]=visual;
 }
 return result;
}

import {useEffect,useRef,useState} from 'react';
import {write,type DeviceModel} from '../api';
import {useNotifications} from '../ui/notifications';
import {modelErrors,sameModel,type DeviceModelEntry,type ProtocolSchema} from './device-models';
const key=(name:string)=>'arena.device-model.'+name;
interface State {draft:DeviceModel;parameters:string;revision:string;blocked:boolean}
function initial(entry:DeviceModelEntry):State{
 if(!entry.read_only)try{const local=JSON.parse(localStorage.getItem(key(entry.definition.name))||'null');if(local?.draft?.name===entry.definition.name&&typeof local.parameters==='string'&&local.draft.parameters&&typeof local.draft.parameter_source==='string')return {...local,blocked:local.revision!==entry.revision};}catch{/* Draft persistence is optional. */}
 return {draft:entry.definition,parameters:JSON.stringify(entry.definition.parameters,null,2),revision:entry.revision,blocked:false};
}
// Mounted per identity: late saves never replace another model's draft.
export function useDeviceModelEditor(entry:DeviceModelEntry,schemas:ProtocolSchema[],onSaved:(saved:DeviceModelEntry)=>void){
 const [state,setState]=useState(()=>initial(entry)),[saving,setSaving]=useState(false),[failure,setFailure]=useState('');
 const notify=useNotifications(),current=useRef({state,entry,schemas,onSaved}),mounted=useRef(false),writing=useRef(false),flush=useRef(async()=>{});
 current.current={state,entry,schemas,onSaved};
 const errors=modelErrors(state.draft,schemas.find(s=>s.id===state.draft.protocol),state.parameters),dirty=!sameModel(state.draft,entry.definition)||!!errors.parameters;
 const persist=(value:State)=>{try{localStorage.setItem(key(value.draft.name),JSON.stringify(value));}catch{}};
 const change=(next:State)=>{persist(next);current.current.state=next;setState(next);setFailure('');};
 flush.current=async()=>{
  const c=current.current,snapshot=c.state;
  if(writing.current||snapshot.blocked||c.entry.read_only||sameModel(snapshot.draft,c.entry.definition)||Object.keys(modelErrors(snapshot.draft,c.schemas.find(s=>s.id===snapshot.draft.protocol),snapshot.parameters)).length)return;
  writing.current=true;if(mounted.current)setSaving(true);
  try{
   const saved=await write<DeviceModelEntry>('device-models/'+encodeURIComponent(snapshot.draft.name),{revision:snapshot.revision,definition:snapshot.draft},'PUT');
   current.current.entry=saved;
   const latest=current.current.state,next={...latest,revision:saved.revision};current.current.state=next;
   if(sameModel(latest.draft,snapshot.draft)&&latest.parameters===snapshot.parameters)try{localStorage.removeItem(key(snapshot.draft.name));}catch{}else persist(next);
   current.current.onSaved(saved);if(mounted.current)setState(next);
  }catch(error){const next={...current.current.state,blocked:true};current.current.state=next;persist(next);if(mounted.current){setState(next);setFailure(String(error));notify('型号自动保存失败，草稿已保留：'+String(error),'error');}}
  finally{writing.current=false;if(mounted.current)setSaving(false);else if(!current.current.state.blocked)void flush.current();}
 };
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;void flush.current();};},[]);
 useEffect(()=>{if(!dirty||entry.read_only||state.blocked||saving)return;const timer=setTimeout(()=>void flush.current(),650);return()=>clearTimeout(timer);},[state,dirty,saving,entry.read_only,schemas]);
 const patch=(patch:Partial<DeviceModel>)=>{const draft={...current.current.state.draft,...patch};change({...current.current.state,draft,parameters:Object.prototype.hasOwnProperty.call(patch,"parameters")?JSON.stringify(patch.parameters,null,2):current.current.state.parameters});};
 const raw=(parameters:string)=>{let draft=current.current.state.draft;try{const value=JSON.parse(parameters);if(value&&!Array.isArray(value)&&typeof value==='object')draft={...draft,parameters:value};}catch{}change({...current.current.state,draft,parameters});};
 const discard=(latest:DeviceModelEntry)=>{const next={draft:latest.definition,parameters:JSON.stringify(latest.definition.parameters,null,2),revision:latest.revision,blocked:false};try{localStorage.removeItem(key(next.draft.name));}catch{}current.current.entry=latest;current.current.state=next;setState(next);setFailure('');};
 const retry=(latest:DeviceModelEntry)=>{current.current.entry=latest;change({...current.current.state,revision:latest.revision,blocked:false});};
 return {draft:state.draft,parameters:state.parameters,blocked:state.blocked,saving,dirty,errors,failure,patch,raw,discard,retry};
}

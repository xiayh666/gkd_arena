import {robotKey} from './robot-definition';
import ModuleTree from "./ModuleTree";
import {programValidation} from "./program-validation";
import {useCallback,useEffect,useRef,useState} from 'react';
import {Box,ListItemIcon,Menu,MenuItem,TextField,Typography} from '@mui/material';
import {Plus,RefreshCw,Pencil,Trash2,Terminal,Code} from 'lucide-react';
import {request,write,type Definition,type ProgramDocument,type ProgramSpec} from '../api';
import {useNotifications} from '../ui/notifications';
import ProgramProperties from './ProgramProperties';
export function useProgramEditor(definition:Definition,active:boolean,selected:string|null,onSelect:(id:string|null)=>void,onSaved?:()=>void,variantId?:string){
 const notify=useNotifications(),[saved,setSaved]=useState<ProgramDocument|null>(null),[draft,setDraft]=useState<ProgramSpec[]>([]),[busy,setBusy]=useState(false),[adding,setAdding]=useState(false),[name,setName]=useState(''),[error,setError]=useState('');
 const [syncing,setSyncing]=useState(false),[syncError,setSyncError]=useState('');
 const documentRef=useRef<ProgramDocument|null>(null),draftRef=useRef<ProgramSpec[]>([]),writing=useRef(false),blocked=useRef(false),conflict=useRef(false),failedSnapshot=useRef<string|null>(null),flush=useRef<()=>Promise<void>>(async()=>{});
 const [menu,setMenu]=useState<{left:number;top:number;id:string|null}|null>(null),[renaming,setRenaming]=useState<string|null>(null);
 const generation=useRef(0),mounted=useRef(true),cancelEdit=useRef(false),pendingEdit=useRef<(()=>void)|null>(null);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;void flush.current();};},[]);
 const endpoint='definitions/'+encodeURIComponent(robotKey(definition))+(variantId&&variantId!=='default'?'/variants/'+encodeURIComponent(variantId):'')+'/programs';
 const lastEndpoint=useRef(endpoint);
 useEffect(()=>{if(lastEndpoint.current!==endpoint){lastEndpoint.current=endpoint;generation.current++;setSaved(null);setDraft([]);documentRef.current=null;setError('');blocked.current=false;setBusy(false);}},[endpoint]);
 const cacheKey='arena.program.draft.v1.'+endpoint;
 const reload=useCallback(async(discard=false)=>{
  const current=++generation.current;setBusy(true);setError('');
  try{const doc=await request<ProgramDocument>(endpoint);if(current===generation.current&&mounted.current){
   let pending:{revision:string;programs:ProgramSpec[]}|null=null;
   try{if(discard)window.localStorage.removeItem(cacheKey);else pending=JSON.parse(window.localStorage.getItem(cacheKey)||'null');}catch{/* Storage is optional. */}
   if(pending&&(!Array.isArray(pending.programs)||typeof pending.revision!=='string'))pending=null;
   const differs=!!pending&&JSON.stringify(pending.programs)!==JSON.stringify(doc.programs);
   blocked.current=differs&&pending!.revision!==doc.revision;
   conflict.current=blocked.current;
   documentRef.current=blocked.current?{...doc,revision:pending!.revision}:doc;
   draftRef.current=differs?pending!.programs:doc.programs;
   setSaved(documentRef.current);setDraft(draftRef.current);
   setSyncError(blocked.current?'配置已被其他页面修改，本地内容已保留。':'');
  }}
  catch(e){if(current===generation.current&&mounted.current){const message=String(e instanceof Error?e.message:e);setError(message);notify('程序配置加载失败：'+message,'error');}}
  finally{if(current===generation.current&&mounted.current)setBusy(false);}
 },[endpoint,notify,cacheKey]);
 useEffect(()=>{if(active&&!saved&&!busy&&!error)void reload();},[active,saved,busy,error,reload]);

 const dirty=!!saved&&JSON.stringify(saved.programs)!==JSON.stringify(draft);
 draftRef.current=draft;
 const validation=programValidation(draft,definition);
 flush.current=async()=>{
  const base=documentRef.current,snapshot=draftRef.current;
  if(writing.current||blocked.current||!base||programValidation(snapshot,definition)||JSON.stringify(base.programs)===JSON.stringify(snapshot))return;
  writing.current=true;
  if(mounted.current){setSyncing(true);setSyncError('');}
  let succeeded=false;
  try{
   const doc=await write<ProgramDocument>(endpoint,{revision:base.revision,programs:snapshot},'PUT');
   documentRef.current=doc;succeeded=true;
   const latest=draftRef.current;
   try{if(JSON.stringify(latest)===JSON.stringify(doc.programs))window.localStorage.removeItem(cacheKey);else window.localStorage.setItem(cacheKey,JSON.stringify({revision:doc.revision,programs:latest}));}catch{/* Storage is optional. */}
   if(mounted.current){setSaved(doc);onSaved?.();}
  }catch(e){
   const message=String(e instanceof Error?e.message:e);
   blocked.current=true;conflict.current=message.includes('conflict');failedSnapshot.current=JSON.stringify(snapshot);
   if(mounted.current){setSyncError('自动保存失败：'+message);notify('自动保存失败：'+message+'。本地内容已保留。','error');}
  }finally{
   writing.current=false;
   if(mounted.current)setSyncing(false);
   else if(succeeded)void flush.current();
  }
 };
 useEffect(()=>{
  if(!saved)return;
  if(!dirty){if(!writing.current){try{window.localStorage.removeItem(cacheKey);}catch{/* Optional storage. */}}return;}
  try{window.localStorage.setItem(cacheKey,JSON.stringify({revision:saved.revision,programs:draft}));}catch{/* Storage is optional. */}
  if(blocked.current&&!conflict.current&&failedSnapshot.current!==JSON.stringify(draft)){blocked.current=false;setSyncError('');}
  if(validation||adding||renaming||blocked.current||syncing)return;
  const timer=window.setTimeout(()=>void flush.current(),500);
  return()=>window.clearTimeout(timer);
 },[saved,draft,dirty,validation,adding,renaming,syncing,cacheKey]);
 useEffect(()=>{
  const retry=()=>{if(!conflict.current){blocked.current=false;void flush.current();}};
  window.addEventListener('online',retry);return()=>window.removeEventListener('online',retry);
 },[syncError]);
 const program=draft.find(p=>'program:'+p.id===selected);
 const invalidName=!/^[a-zA-Z0-9_-]{1,64}$/.test(name)||draft.some(p=>p.id===name&&p.id!==renaming);
 const finishEdit=()=>{
  if(cancelEdit.current){cancelEdit.current=false;return;}
  if(!name.trim()){setAdding(false);setRenaming(null);return;}
  if(invalidName)return;
  if(renaming){
   setDraft(draft.map(p=>({...p,id:p.id===renaming?name:p.id,depends_on:p.depends_on.map(id=>id===renaming?name:id)})));
  }else{
   setDraft([...draft,{id:name,purpose:'other',execution:{kind:'native'},command:[''],interfaces:[],depends_on:[],critical:false,restart:{mode:'never'},ready_file:null,startup_timeout_ms:3000}]);
  }
  onSelect('program:'+name);setAdding(false);setRenaming(null);setName('');
 };
 const context=(event:React.MouseEvent,id:string|null)=>{
  event.preventDefault();event.stopPropagation();
  if(id)onSelect('program:'+id);
  setMenu({left:event.clientX,top:event.clientY,id});
 };
 const action=(run:()=>void)=>()=>{setMenu(null);run();};
 const editAction=(run:()=>void)=>()=>{pendingEdit.current=run;setMenu(null);};
 const target=draft.find(p=>p.id===menu?.id);
 const editor=<TextField autoFocus fullWidth size="small" variant="standard" label="程序标识" value={name} onChange={e=>setName(e.target.value)} onBlur={finishEdit} onKeyDown={event=>{
  if(event.key==='Enter'){event.preventDefault();finishEdit();}
  if(event.key==='Escape'){event.preventDefault();cancelEdit.current=true;setAdding(false);setRenaming(null);setName('');}
 }} error={!!name&&invalidName}/>;
 const list=<Box aria-busy={syncing} tabIndex={0} sx={{minHeight:'100%'}} onContextMenu={event=>context(event,null)} onKeyDown={event=>{
  if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){
   event.preventDefault();const bounds=event.currentTarget.getBoundingClientRect();setMenu({left:bounds.left+16,top:bounds.top+16,id:(event.target as HTMLElement).closest<HTMLElement>('[data-program-id]')?.dataset.programId || (selected?.startsWith('program:')?selected.slice(8):null)});
  }
 }}>
  {busy&&!saved&&<Typography variant="body2">加载程序配置…</Typography>}
  <ModuleTree flat selected={selected} onSelect={onSelect} groups={[{id:'programs',label:'程序',items:(saved?draft:definition.programs).map(p=>({id:'program:'+p.id,label:p.id,ariaLabel:'程序 '+p.id,icon:<Code size={16}/>,detail:'execution' in p?((p as ProgramSpec).execution.kind==='docker_image'?'镜像':'原生'):undefined,editor:renaming===p.id?editor:undefined}))}]} onContextMenu={(event,id)=>context(event,id.slice(8))} onDoubleClick={id=>{const name=id.slice(8);if(saved&&!saved.programs.some(p=>p.id===name)){setName(name);setRenaming(name);}}} extra={adding?editor:undefined}/>
  <Menu disableRestoreFocus slotProps={{transition:{onExited:()=>{const run=pendingEdit.current;pendingEdit.current=null;run?.();}}}} open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined}>
   <MenuItem disabled={!saved||busy||adding||!!renaming} onClick={editAction(()=>{cancelEdit.current=false;setName('');setAdding(true);})}><ListItemIcon><Plus size={20}/></ListItemIcon>添加程序</MenuItem>
   {target&&<MenuItem disabled={busy} onClick={action(()=>onSelect('program:'+target.id))}><ListItemIcon><Pencil size={20}/></ListItemIcon>编辑属性</MenuItem>}
   {target&&!saved?.programs.some(p=>p.id===target.id)&&<MenuItem disabled={busy} onClick={editAction(()=>{cancelEdit.current=false;setName(target.id);setRenaming(target.id);})}><ListItemIcon><Pencil size={20}/></ListItemIcon>重命名</MenuItem>}
   {target?.command===null&&!target.native_launch&&<MenuItem disabled={busy} onClick={action(()=>{setDraft(draft.map(p=>p.id===target.id?{...p,command:['']}:p));onSelect('program:'+target.id);})}><ListItemIcon><Terminal size={20}/></ListItemIcon>修改启动入口</MenuItem>}
   {target&&<MenuItem disabled={busy} onClick={action(()=>{setDraft(draft.filter(p=>p.id!==target.id));if(selected==='program:'+target.id)onSelect(null);})} sx={{color:'error.main'}}><ListItemIcon sx={{color:'inherit'}}><Trash2 size={20}/></ListItemIcon>删除程序</MenuItem>}
   {(syncError||error)&&<MenuItem onClick={action(()=>{blocked.current=false;setSyncError('');if(!documentRef.current)void reload();else void flush.current();})}><ListItemIcon><RefreshCw size={20}/></ListItemIcon>重试同步</MenuItem>}
   {(syncError||error)&&<MenuItem onClick={action(()=>{setAdding(false);setRenaming(null);void reload(true);})}>放弃本地更改并重新加载</MenuItem>}
  </Menu>
 </Box>;
 const properties=program?<ProgramProperties program={program} programs={draft} definition={definition} disabled={busy} onChange={p=>setDraft(draft.map(old=>old.id===p.id?p:old))} onVisit={id=>onSelect('program:'+id)}/>:null;
 return {list,properties,dirty,hasDocument:!!saved};
}

import {robotKey} from './robot-definition';
import ModuleTree from "./ModuleTree";
import {programValidation} from "./program-validation";
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Box,ListItemIcon,Menu,MenuItem,TextField,Typography} from '@mui/material';
import {Plus,RefreshCw,Pencil,Trash2,Terminal,Code} from 'lucide-react';
import {useStorageKey} from '../accounts/account';
import {useRevision} from '../ui/useRevision';
import {programRepository, isProgramDraft} from './repository';
import {useQuery} from '../ui/useQuery';
import {workspaceTask} from '../application/workspace';
import {type Definition,type ProgramDocument,type ProgramSpec} from '../api';
import {useNotifications} from '../ui/notifications';
import ProgramProperties from './ProgramProperties';
export function useProgramEditor(definition:Definition,active:boolean,selected:string|null,onSelect:(id:string|null)=>void,onSaved?:()=>void,variantId?:string){
 const notify = useNotifications();
 const [adding, setAdding] = useState(false), [name, setName] = useState('');
 const [menu,setMenu]=useState<{left:number;top:number;id:string|null}|null>(null),[renaming,setRenaming]=useState<string|null>(null);
 const cancelEdit = useRef(false), pendingEdit = useRef<(() => void) | null>(null);
 const key = robotKey(definition);
 const repository = useMemo(() => programRepository(key, variantId), [key, variantId]);
 const cacheKey = useStorageKey(repository.draftKey);
 const [requested, setRequested] = useState('');
 const discard = useRef<string>();
 useLayoutEffect(() => {
  if (active) setRequested(cacheKey);
 }, [cacheKey, active]);
 const query = useQuery(cacheKey, () => workspaceTask(repository.read), requested === cacheKey);
 const {loading: busy, error} = query;
 useEffect(() => {
  if (error) notify('程序配置加载失败：' + error.message, 'error');
 }, [error, notify]);

 const edit = useRevision<ProgramDocument, ProgramSpec[]>(cacheKey, query.data, {
  value: doc => doc.programs,
  decode: raw => isProgramDraft(raw) ? {revision:raw.revision, value:raw.programs} : undefined,
  encode: programs => ({programs}),
  valid: programs => !programValidation(programs, definition),
  paused: adding || !!renaming || busy,
  delay: 500,
  save: (revision, programs) => workspaceTask(repository.save(revision, programs)),
  committed: onSaved,
  rejected: error => notify('自动保存失败：' + error.message + '。本地内容已保留。', 'error'),
 });
 useLayoutEffect(() => {
  if (discard.current !== cacheKey || query.status === 'pending') return;
  discard.current = undefined;
  if (query.status === 'success') edit.discard(query.data);
 }, [cacheKey, query.status, query.data]);
 useLayoutEffect(() => {
  pendingEdit.current = null;
  setMenu(null);
  setAdding(false);
  setRenaming(null);
  setName('');
  discard.current = undefined;
 }, [cacheKey]);
 const {saved, dirty, saving:syncing, blocked:syncError, change:setDraft} = edit;
 const draft = edit.draft ?? [];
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
   {(syncError||error)&&<MenuItem onClick={action(()=>{if(error) query.reload(); else edit.retry();})}><ListItemIcon><RefreshCw size={20}/></ListItemIcon>重试同步</MenuItem>}
   {(syncError||error)&&<MenuItem onClick={action(()=>{setAdding(false);setRenaming(null);discard.current=cacheKey;query.reload();})}>放弃本地更改并重新加载</MenuItem>}
  </Menu>
 </Box>;
 const properties=program?<ProgramProperties program={program} programs={draft} definition={definition} disabled={busy} onChange={p=>setDraft(draft.map(old=>old.id===p.id?p:old))} onVisit={id=>onSelect('program:'+id)}/>:null;
 return {list,properties,dirty,hasDocument:!!saved};
}

import {robotKey} from './robot-definition';
import ModuleTree from "./ModuleTree";
import {programValidation} from "./program-validation";
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Box,ListItemIcon,Menu,MenuItem,TextField,Typography} from '@mui/material';
import {Plus,RefreshCw,Pencil,Trash2,Terminal,Code} from 'lucide-react';
import {DraftWriter} from '../core/DraftWriter';
import {exchange} from '../core/http';
import {useTaskSlot} from '../ui/useTaskSlot';
import {workspaceTask,type Definition,type ProgramDocument,type ProgramSpec} from '../api';
import {useNotifications} from '../ui/notifications';
import ProgramProperties from './ProgramProperties';
export function useProgramEditor(definition:Definition,active:boolean,selected:string|null,onSelect:(id:string|null)=>void,onSaved?:()=>void,variantId?:string){
 const notify=useNotifications(),[saved,setSaved]=useState<ProgramDocument|null>(null),[draft,setDraft]=useState<ProgramSpec[]>([]),[busy,setBusy]=useState(false),[adding,setAdding]=useState(false),[name,setName]=useState(''),[error,setError]=useState('');
 const [syncing,setSyncing]=useState(false),[syncError,setSyncError]=useState('');
 const [menu,setMenu]=useState<{left:number;top:number;id:string|null}|null>(null),[renaming,setRenaming]=useState<string|null>(null);
 const cancelEdit = useRef(false), pendingEdit = useRef<(() => void) | null>(null);
 const endpoint = 'definitions/' + encodeURIComponent(robotKey(definition)) +
  (variantId && variantId !== 'default' ? '/variants/' + encodeURIComponent(variantId) : '') + '/programs';
 const cacheKey = 'arena.program.draft.v1.' + endpoint;
 const listing = useTaskSlot();
 // Write completions and deferred flushes retain their original variant's
 // state. Switching endpoints never gives an old request the new draft.
 const edit = useMemo(() => ({
  writer: new DraftWriter(), mounted: false, blocked: false, conflict: false,
  base: null as ProgramDocument | null, latest: [] as ProgramSpec[],
  failedSnapshot: '', flush: () => {},
 }), [endpoint]);
 useLayoutEffect(() => {
  edit.mounted = true;
  setSaved(null); setDraft([]); setError(''); setBusy(false);
  setSyncing(false); setSyncError('');
  return () => {
   listing.cancel();
   edit.mounted = false;
   edit.writer.leave(() => edit.flush());
  };
 }, [edit, listing]);
 const reload = useCallback((discard = false) => {
  setBusy(true);
  setError('');
  return listing.start(workspaceTask(exchange<ProgramDocument>(endpoint)), {
   success(doc) {
    let pending: {revision:string; programs:ProgramSpec[]} | null = null;
    try {
     if (discard) window.localStorage.removeItem(cacheKey);
     else pending = JSON.parse(window.localStorage.getItem(cacheKey) || 'null');
    } catch { /* Optional storage. */ }
    if (pending && (!Array.isArray(pending.programs) || typeof pending.revision !== 'string')) pending = null;
    const differs = pending && JSON.stringify(pending.programs) !== JSON.stringify(doc.programs);
    edit.blocked = edit.conflict = !!differs && pending!.revision !== doc.revision;
    edit.base = edit.blocked ? {...doc, revision:pending!.revision} : doc;
    edit.latest = differs ? pending!.programs : doc.programs;
    setSaved(edit.base);
    setDraft(edit.latest);
    setSyncError(edit.blocked ? '配置已被其他页面修改，本地内容已保留。' : '');
   },
   failure(error) {
    setError(error.message);
    notify('程序配置加载失败：' + error.message, 'error');
   },
   settled: () => setBusy(false),
  }, 'latest');
 }, [endpoint, notify, cacheKey, edit, listing]);
 useEffect(() => {
  if (active && !saved && !busy && !error) void reload();
 }, [active, saved, busy, error, reload]);

 const dirty = !!saved && JSON.stringify(saved.programs) !== JSON.stringify(draft);
 if (edit.base === saved) edit.latest = draft;
 const validation = programValidation(draft, definition);
 edit.flush = () => {
  const base = edit.base, snapshot = edit.latest;
  if (edit.writer.busy || edit.blocked || !base || programValidation(snapshot, definition) ||
      JSON.stringify(base.programs) === JSON.stringify(snapshot)) return;
  if (edit.mounted) { setSyncing(true); setSyncError(''); }
  edit.writer.save({
   task: workspaceTask(exchange<ProgramDocument>(endpoint, 'PUT', {body:{revision:base.revision, programs:snapshot}})),
   success(doc) {
    edit.base = doc;
    try {
     if (JSON.stringify(edit.latest) === JSON.stringify(doc.programs)) window.localStorage.removeItem(cacheKey);
     else window.localStorage.setItem(cacheKey, JSON.stringify({revision:doc.revision, programs:edit.latest}));
    } catch { /* Optional storage. */ }
    if (edit.mounted) { setSaved(doc); onSaved?.(); }
   },
   failure(error) {
    const message = error.message;
    edit.blocked = true;
    edit.conflict = message.includes('conflict');
    edit.failedSnapshot = JSON.stringify(snapshot);
    if (edit.mounted) {
     setSyncError('自动保存失败：' + message);
     notify('自动保存失败：' + message + '。本地内容已保留。', 'error');
    }
   },
   settled() { if (edit.mounted) setSyncing(false); },
  });
 };
 useEffect(() => {
  if (!saved || edit.base !== saved) return;
  if (!dirty) {
   if (!edit.writer.busy) try { window.localStorage.removeItem(cacheKey); } catch { /* Optional storage. */ }
   return;
  }
  try { window.localStorage.setItem(cacheKey, JSON.stringify({revision:saved.revision, programs:draft})); }
  catch { /* Optional storage. */ }
  if (edit.blocked && !edit.conflict && edit.failedSnapshot !== JSON.stringify(draft)) {
   edit.blocked = false;
   setSyncError('');
  }
  if (validation || adding || renaming || edit.blocked || syncing) return;
  return edit.writer.schedule(500, () => edit.flush());
 }, [edit, saved, draft, dirty, validation, adding, renaming, syncing, cacheKey]);
 useEffect(() => {
  const retry = () => { if (!edit.conflict) { edit.blocked = false; edit.flush(); } };
  window.addEventListener('online', retry);
  return () => window.removeEventListener('online', retry);
 }, [edit]);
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
   {(syncError||error)&&<MenuItem onClick={action(()=>{edit.blocked=false;setSyncError('');if(!edit.base)void reload();else edit.flush();})}><ListItemIcon><RefreshCw size={20}/></ListItemIcon>重试同步</MenuItem>}
   {(syncError||error)&&<MenuItem onClick={action(()=>{setAdding(false);setRenaming(null);void reload(true);})}>放弃本地更改并重新加载</MenuItem>}
  </Menu>
 </Box>;
 const properties=program?<ProgramProperties program={program} programs={draft} definition={definition} disabled={busy} onChange={p=>setDraft(draft.map(old=>old.id===p.id?p:old))} onVisit={id=>onSelect('program:'+id)}/>:null;
 return {list,properties,dirty,hasDocument:!!saved};
}

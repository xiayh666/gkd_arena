import {menuPosition} from '../ui/menu-trigger';
import {robotKey} from './robot-definition';
import ModuleTree from "./ModuleTree";
import {changeProgram, programRules, validNewProgram} from './editing';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Box,Button,ListItemIcon,Menu,MenuItem,TextField,Typography} from '@mui/material';
import {Plus,RefreshCw,Pencil,Trash2,Terminal,Code} from 'lucide-react';
import {useStorageKey} from '../accounts/account';
import {useDocument} from './useDocument';
import {programRepository} from './repository';
import {useQuery} from '../ui/useQuery';
import {type Definition,type ProgramSpec} from '../api';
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
 useLayoutEffect(() => {
  if (active) setRequested(cacheKey);
 }, [cacheKey, active]);
 const query = useQuery(cacheKey, () => repository.read, requested === cacheKey);
 const error = query.error;
 const failed = (reason: Error) => notify('程序配置加载失败：' + reason.message, 'error');
 useEffect(() => {
  if (error) failed(error);
 }, [error, notify]);
 const edit = useDocument({
  key:cacheKey, query, source:query.data, read:repository.read, select:doc => doc, replace:(_, saved) => saved, failed,
  rules:{
   ...programRules(key, variantId || 'default', definition),
   paused:adding || !!renaming,
   committed:onSaved,
   rejected:reason => notify('自动保存失败：' + reason.message + '。本地内容已保留。', 'error'),
  },
 });
 const busy = edit.reading;
 useLayoutEffect(() => {
  pendingEdit.current = null;
  setMenu(null);
  setAdding(false);
  setRenaming(null);
  setName('');
  cancelEdit.current = false;
 }, [cacheKey]);
 const {saved, dirty, saving:syncing, blocked:syncError} = edit;
 const change = (action: Parameters<typeof changeProgram>[2]) => {
  if (saved && !busy) edit.modify(previous => changeProgram(previous, saved, action));
 };
 const draft = edit.draft ?? [];
 const program=draft.find(p=>'program:'+p.id===selected);
 const invalidName = !validNewProgram(draft, name, renaming);
 const finishEdit=()=>{
  if(cancelEdit.current){cancelEdit.current=false;return;}
  if(!name.trim()){setAdding(false);setRenaming(null);return;}
  if (invalidName || busy || !saved) return;
  change({type:'name', name, rename:renaming});
  onSelect('program:'+name);setAdding(false);setRenaming(null);setName('');
 };
 const context=(event:React.MouseEvent,id:string|null)=>{
  event.preventDefault();event.stopPropagation();
  if(id)onSelect('program:'+id);
  setMenu({...menuPosition(event),id});
 };
 const action=(run:()=>void)=>()=>{setMenu(null);run();};
 const editAction=(run:()=>void)=>()=>{pendingEdit.current=run;setMenu(null);};
 const cannotAdd = !saved || busy || adding || !!renaming;
 const beginAdd = () => {cancelEdit.current=false;setName('');setAdding(true);};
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
  {saved && <Button size="small" startIcon={<Plus size={16}/>} sx={{px:1,borderRadius:'8px'}} disabled={cannotAdd} onClick={beginAdd}>添加程序</Button>}
  <ModuleTree flat selected={selected} onSelect={onSelect} groups={[{id:'programs',label:'程序',items:(saved?draft:definition.programs).map(p=>({id:'program:'+p.id,label:p.id,ariaLabel:'程序 '+p.id,icon:<Code size={16}/>,detail:'execution' in p?((p as ProgramSpec).execution.kind==='docker_image'?'镜像':'原生'):undefined,editor:renaming===p.id?editor:undefined}))}]} onContextMenu={(event,id)=>context(event,id.slice(8))} onDoubleClick={id=>{const name=id.slice(8);if(saved&&!saved.programs.some(p=>p.id===name)){setName(name);setRenaming(name);}}} extra={adding?editor:undefined}/>
  <Menu disableRestoreFocus slotProps={{transition:{onExited:()=>{const run=pendingEdit.current;pendingEdit.current=null;run?.();}}}} open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined}>
   {!target && <MenuItem disabled={cannotAdd} onClick={editAction(beginAdd)}>
     <ListItemIcon><Plus size={18}/></ListItemIcon>添加程序
   </MenuItem>}
   {target&&!saved?.programs.some(p=>p.id===target.id)&&<MenuItem disabled={busy} onClick={editAction(()=>{cancelEdit.current=false;setName(target.id);setRenaming(target.id);})}><ListItemIcon><Pencil size={20}/></ListItemIcon>重命名</MenuItem>}
   {target?.command===null&&!target.native_launch&&<MenuItem disabled={busy} onClick={action(()=>{change({type:'customize', id:target.id});onSelect('program:'+target.id);})}><ListItemIcon><Terminal size={20}/></ListItemIcon>修改启动入口</MenuItem>}
   {edit.canRetry&&<MenuItem disabled={edit.busy} onClick={action(edit.retry)}><ListItemIcon><RefreshCw size={20}/></ListItemIcon>重试同步</MenuItem>}
   {(syncError||error)&&<MenuItem disabled={edit.busy} onClick={action(()=>{setAdding(false);setRenaming(null);edit.discardChanges();})}>放弃本地更改并重新加载</MenuItem>}
   {target&&<MenuItem disabled={busy} onClick={action(()=>{change({type:'remove', id:target.id});if(selected==='program:'+target.id)onSelect(null);})} sx={{color:'error.main'}}><ListItemIcon sx={{color:'inherit'}}><Trash2 size={20}/></ListItemIcon>删除程序</MenuItem>}
  </Menu>
 </Box>;
 const properties=program?<ProgramProperties program={program} programs={draft} definition={definition} disabled={busy} onChange={value=>change({type:'properties', value})} onVisit={id=>onSelect('program:'+id)}/>:null;
 return {list,properties,dirty,hasDocument:!!saved};
}

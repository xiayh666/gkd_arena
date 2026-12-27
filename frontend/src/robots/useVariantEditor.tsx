import {DropDownIcon, menuPosition} from '../ui/menu-trigger';
import {menuColors} from '../ui/material-menu';
import SelectionPanel from '../ui/SelectionPanel';
import {robotKey} from './robot-definition';
import {canLeaveVariant, configuredRobot, createVariant as createProto, patchVariant, removeVariant, variantRules, variantIssue} from './editing';
import {useLayoutEffect,useEffect,useMemo,useRef,useState} from 'react';
import {Box,Button,Chip,MenuItem,ListItemIcon,TextField,Typography} from '@mui/material';
import {Copy,Pencil,RefreshCw,Trash2,Layers} from 'lucide-react';
import {useServices} from '../ui/Application';
import {StorageAccess} from '../core/storage';
import {useStorageKey} from '../accounts/account';
import {useDocument} from './useDocument';
import {useQuery} from '../ui/useQuery';
import {variantRepository} from './repository';
import {useCommand} from '../ui/useCommand';
import {type Definition,type RobotVariantSpec,type DeviceModel} from '../api';
import {useNotifications} from '../ui/notifications';
import ProtoCreateDialog from './ProtoCreateDialog';

export function useVariantEditor(definition:Definition,models:DeviceModel[]=[],assembling=false){
 const notify=useNotifications();
 const storage = useServices().read(StorageAccess);
 const key = robotKey(definition);
 const repository = useMemo(() => variantRepository(key), [key]);
 const selectionKey = useStorageKey(repository.selectionKey);
 const listing = useQuery(selectionKey, () => repository.read);
 const mutation = useCommand(selectionKey);
 const variants = listing.data ?? [];
 const [choice, select] = useState<{key:string; id:string}>();
 const initial = useMemo(() => {
  if (assembling) return 'assembly';
  try { return storage.device().getItem(selectionKey) || 'default'; } catch { return 'default'; }
 }, [storage, selectionKey, assembling]);
 const requested = choice?.key === selectionKey ? choice.id : initial;
 const id = listing.data && !variants.some(v => v.id === requested) ? 'default' : requested;
 const selected = variants.find(v => v.id === id), base = variants.find(v => v.id === 'default');
 const cacheKey = useStorageKey(repository.draftKey(id));
 const [menu,setMenu]=useState<{left:number;top:number}|null>(null),[naming,setNaming]=useState<'copy'|'rename'|null>(null),[name,setName]=useState(''),[creating,setCreating]=useState(false);
 const pendingName=useRef<'copy'|'rename'|null>(null),trigger=useRef<HTMLButtonElement|null>(null),cancelName=useRef(false);
 const [anchor,setAnchor]=useState<HTMLElement|null>(null),[search,setSearch]=useState('');
 const trimmedName = name.trim(), nameTooLong = [...trimmedName].length > 64;
 useEffect(() => {
  if (selected) try { storage.device().setItem(selectionKey, id); } catch { /* Optional. */ }
 }, [storage, selectionKey, id, selected]);
 useEffect(() => {
  if (listing.error) notify('PROTO 加载失败：' + listing.error.message, 'error');
 }, [listing.error, notify]);

 const edit = useDocument({
  key:cacheKey, query:listing, source:selected, read:repository.read, mutating:mutation.busy,
  select:values => values.find(v => v.id === id),
  replace:(values, saved) => values.map(v => v.id === saved.id ? saved : v),
  failed:reason => notify('PROTO 加载失败：' + reason.message, 'error'),
  rules:{
   ...variantRules(key, id, models), paused:!!naming,
   rejected:reason => notify('自动保存失败：' + reason.message + '，本地修改已保留', 'error'),
  },
 });
 const draft = edit.draft ?? null, dirty = edit.dirty, syncing = edit.busy;
 const issue = dirty && draft ? variantIssue(draft, models) : undefined;
 const selection = {selected, dirty, busy:syncing};
 const canLeave = canLeaveVariant(selection);
 useLayoutEffect(() => {
  setMenu(null); setNaming(null); setAnchor(null); setCreating(false); setSearch('');
  pendingName.current = null;
 }, [selectionKey]);
 const error = listing.error?.message || edit.failure?.message ||
  (edit.blocked ? '配置已更新或尚未确认，本地修改已保留。右键重新载入可放弃本地修改。' : '');
 useEffect(()=>{
  const leave=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue='';}};
  window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);
 },[dirty]);
 function patch(value: Partial<RobotVariantSpec>) {
  if (id === 'default') {
   notify('打开 PROTO 管理面板，添加或复制 PROTO 后即可编辑', 'info');
   return;
  }
  if (mutation.busy || edit.reading) return;
  edit.modify(previous => patchVariant(previous, value, models));
 }
 function choose(next: string) {
  if (!canLeave) return notify('当前 PROTO 有待保存的修改', 'warning');
  select({key:selectionKey, id:next});
 }
 async function createVariant(spec: RobotVariantSpec) {
  await mutation.submit(createProto(key, selection, spec, models), {
   success(saved) {
    listing.update(values => [...values, saved]);
    select({key:selectionKey, id:saved.id});
    setSearch('');
   },
   failure(error) { throw error; },
  });
 }
 const finishName=async()=>{
  if(cancelName.current){cancelName.current=false;return;}
  if(!naming||!trimmedName||nameTooLong||syncing)return;
  if(naming==='rename'){patch({name:trimmedName});setSearch('');setNaming(null);return;}
  if(!draft||dirty)return;
  setNaming(null);
  try{await createVariant({...draft,name:trimmedName});}catch(e){notify('创建 PROTO 失败：'+String(e),'error');}
 };
 async function remove() {
  setMenu(null);
  if (!canLeave || id === 'default') return;
  await mutation.submit(removeVariant(key, selection, cacheKey), {
   success() {
    listing.update(values => values.filter(v => v.id !== id));
    select({key:selectionKey, id:'default'});
    setNaming(null);
    setSearch('');
    notify('PROTO 已删除', 'success');
   },
   failure(error) { notify('删除 PROTO 失败：' + error, 'error'); },
  });
 }
 const effective = configuredRobot(definition, selected, draft, models);
 const startName=(mode:'copy'|'rename')=>{cancelName.current=false;setName(mode==='copy'?(draft?.name||'配置')+' 副本':draft?.name||'');setNaming(mode);};
  const nameEditor=<TextField autoFocus fullWidth size="small" label="PROTO 名称" value={name} error={nameTooLong} onChange={e=>setName(e.target.value)} onBlur={()=>void finishName()} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void finishName();}if(e.key==='Escape'){e.stopPropagation();cancelName.current=true;setNaming(null);}}}/>;
 const context=(event:React.MouseEvent,target?:string)=>{
  event.preventDefault();event.stopPropagation();
  if(target&&target!==id){if(!canLeave){notify('当前 PROTO 有待保存的修改','warning');return;}choose(target);}
  setMenu(menuPosition(event));
 };
 const menuItems=<>
   <MenuItem disabled={!selected||dirty||syncing} onClick={()=>{setMenu(null);pendingName.current='copy';}}><ListItemIcon><Copy size={18}/></ListItemIcon>复制为新 PROTO</MenuItem>
   {id!=='default' && <MenuItem disabled={syncing} onClick={()=>{setMenu(null);pendingName.current='rename';}}><ListItemIcon><Pencil size={18}/></ListItemIcon>重命名</MenuItem>}
   {edit.canRetry && <MenuItem disabled={syncing || listing.loading}
     onClick={() => { setMenu(null); edit.retry(); }}><ListItemIcon><RefreshCw size={18}/></ListItemIcon>重试同步</MenuItem>}
   {(dirty||edit.blocked||error) && <MenuItem disabled={syncing} onClick={()=>{setMenu(null);edit.discardChanges();}}>
    <ListItemIcon><RefreshCw size={18}/></ListItemIcon>放弃本地修改并重新载入
   </MenuItem>}
   {id!=='default' && <MenuItem disabled={!selected||dirty||syncing} onClick={()=>void remove()} sx={{color:'error.main'}}>
    <ListItemIcon sx={{color:'inherit'}}><Trash2 size={18}/></ListItemIcon>删除 PROTO
   </MenuItem>}
 </>;
 const toolbar=<Box sx={{display:'flex',alignItems:'center',gap:1,minWidth:0}}>
  <Button ref={trigger} aria-label="PROTO" aria-haspopup="dialog" aria-expanded={!!anchor} aria-controls={anchor?'robot-variant-panel':undefined} disabled={!selected} onClick={event=>{setSearch('');setAnchor(event.currentTarget);}} onContextMenu={event=>context(event)} startIcon={<Layers size={17}/>} endIcon={<DropDownIcon open={!!anchor}/>} sx={{borderRadius:'8px',px:1.25,minWidth:112,maxWidth:240,color:'text.primary',bgcolor:anchor?menuColors.secondaryContainer:'action.hover',whiteSpace:'nowrap'}}>
   <Typography component="span" variant="body2" noWrap>{draft?.name||selected?.spec.name||'PROTO'}</Typography>
  </Button>
  {(dirty||syncing||error)&&<Chip size="small" color={error||issue?'error':dirty?'warning':'default'} title={issue}
    label={error?'保存失败':issue?'待修正':syncing?'正在保存':'待保存'}/>}
  <SelectionPanel id="robot-variant-panel" open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)}
    title="PROTO" labels={{dialog:'PROTO 管理', search:'搜索 PROTO', list:'PROTO 列表', empty:'没有匹配的 PROTO', manage:'管理 PROTO'}}
    search={search} onSearch={setSearch} currentKey={id} icon={<Layers size={20}/>}
    entries={variants.map(v => ({
      key:v.id, label:v.spec.name, manageDisabled:syncing,
      editor:naming === 'rename' && v.id === id ? nameEditor : undefined,
    }))}
    onSelect={choose} onManage={context}
    menu={{label:'PROTO 操作', title:draft?.name || selected?.spec.name || 'PROTO', items:menuItems,
      position:menu, onClose:() => setMenu(null), onExited:() => {
        const next = pendingName.current;
        pendingName.current = null;
        if (next) { setAnchor(trigger.current); startName(next); }
      },
    }}
    actions={[{label:'添加 PROTO', disabled:!base || dirty || !!naming || (syncing && !creating), onClick:() => setCreating(true)}]}>
    {naming === 'copy' && nameEditor}
  </SelectionPanel>
   {creating&&<ProtoCreateDialog variants={variants} busy={syncing} blocked={dirty} onClose={()=>setCreating(false)} onCreate={createVariant}/>}
 </Box>;
 return {id,reload:edit.reload,toolbar,definition:effective,spec:draft,patch,ready:!!selected&&!!draft,modelKey:robotKey(definition)+':'+id+':'+(definition.visual?.source_sha256||definition.visual?.url||''),readOnly:id==='default'||!selected||mutation.busy||edit.reading,error,dirty};
}

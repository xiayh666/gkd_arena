import {robotKey} from './robot-definition';
import {resolveInterfaceDefinition} from "./robot-interfaces";
import {useLayoutEffect,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Box,Button,Chip,Menu,MenuItem,ListItemIcon,TextField,Popover,Typography,IconButton,List,ListItem,ListItemButton,ListItemText,Divider,InputAdornment} from '@mui/material';
import {Copy,Pencil,RefreshCw,Trash2,ChevronDown,Layers,Check,MoreHorizontal,Plus,Search} from 'lucide-react';
import {useStorageKey} from '../accounts/account';
import {useRevision} from '../ui/useRevision';
import {useQuery} from '../ui/useQuery';
import {variantRepository, isVariantDraft} from './repository';
import {useCommand} from '../ui/useCommand';
import {workspaceTask} from '../application/workspace';
import {type Definition,type RobotVariant,type RobotVariantSpec,type DeviceModel} from '../api';
import {useNotifications} from '../ui/notifications';
import ProtoCreateDialog from './ProtoCreateDialog';
const protoRowStyle={borderRadius:'8px',pr:6,gap:1.5,minHeight:52};
function ProtoRowContent({icon,label,selected=false}:{icon:ReactNode;label:string;selected?:boolean}){
 return <>
  <Box sx={{width:24,display:'grid',placeItems:'center',color:selected?'primary.main':'text.secondary'}}>{icon}</Box>
  <ListItemText primary={label} slotProps={{primary:{variant:'body2',noWrap:true,sx:{fontWeight:selected?600:400}}}}/>
 </>;
}
export function useVariantEditor(definition:Definition,onSaved?:()=>void,models:DeviceModel[]=[],assembling=false){
 const notify=useNotifications();
 const key = robotKey(definition);
 const repository = useMemo(() => variantRepository(key), [key]);
 const selectionKey = useStorageKey(repository.selectionKey);
 const listing = useQuery(selectionKey, () => workspaceTask(repository.read));
 const mutation = useCommand(selectionKey);
 const variants = listing.data ?? [];
 const [choice, select] = useState<{key:string; id:string}>();
 const initial = useMemo(() => {
  if (assembling) return 'assembly';
  try { return localStorage.getItem(selectionKey) || 'default'; } catch { return 'default'; }
 }, [selectionKey, assembling]);
 const requested = choice?.key === selectionKey ? choice.id : initial;
 const id = listing.data && !variants.some(v => v.id === requested) ? 'default' : requested;
 const selected = variants.find(v => v.id === id), base = variants.find(v => v.id === 'default');
 const cacheKey = useStorageKey(repository.draftKey(id));
 const discard = useRef<string>();
 const [menu,setMenu]=useState<{left:number;top:number}|null>(null),[naming,setNaming]=useState<'copy'|'rename'|null>(null),[name,setName]=useState(''),[creating,setCreating]=useState(false);
 const pendingName=useRef<'copy'|'rename'|null>(null),trigger=useRef<HTMLButtonElement|null>(null),cancelName=useRef(false);
 const [anchor,setAnchor]=useState<HTMLElement|null>(null),[search,setSearch]=useState('');
 const trimmedName = name.trim(), nameTooLong = [...trimmedName].length > 64;
 useEffect(() => {
  if (selected) try { localStorage.setItem(selectionKey, id); } catch { /* Optional. */ }
 }, [selectionKey, id, selected]);
 useEffect(() => {
  if (listing.error) notify('PROTO 加载失败：' + listing.error, 'error');
 }, [listing.error, notify]);

 const edit = useRevision<RobotVariant, RobotVariantSpec>(cacheKey, selected, {
  value: variant => variant.spec,
  decode: raw => isVariantDraft(raw) ? {revision:raw.revision, value:raw.spec} : undefined,
  encode: spec => ({spec}),
  valid: spec => !!spec.name.trim(),
  readOnly: id === 'default',
  paused: !!naming || mutation.busy || listing.loading,
  save: (revision, spec) => workspaceTask(repository.save(id, revision, spec)),
  committed(saved) {
   listing.update(values => values.map(v => v.id === saved.id ? saved : v));
   onSaved?.();
  },
  rejected(error) { notify('自动保存失败：' + error + '，本地修改已保留', 'error'); },
 });
 useLayoutEffect(() => {
  if (discard.current !== cacheKey || listing.status === 'pending') return;
  discard.current = undefined;
  if (listing.status === 'success' && selected) edit.discard(selected);
 }, [cacheKey, listing.status, selected]);
 const draft = edit.draft ?? null, dirty = edit.dirty, syncing = edit.saving || mutation.busy;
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
  edit.modify(previous => {
   const next = {...previous, ...value};
   if (value.motors || value.entries) {
    const names = new Set([...Object.values(next.motors),
     ...Object.values(next.entries ?? {}).flatMap(e => e.motor ? [e.motor.model] : [])]);
    const frozen = [...(next.device_models ?? [])];
    for (const name of names) {
     const model = models.find(m => m.name === name && m.read_only === false);
     if (model && !frozen.some(m => m.name === name)) {
      const {read_only: _, ...definition} = model;
      frozen.push(definition);
     }
    }
    if (frozen.length) next.device_models = frozen;
   }
   return next;
  });
 }
 function choose(next: string) {
  if (dirty || syncing) return notify('当前 PROTO 有待保存的修改', 'warning');
  select({key:selectionKey, id:next});
 }
 async function createVariant(spec: RobotVariantSpec) {
  if (syncing || dirty) throw new Error('当前 PROTO 有待保存的修改');
  const create = repository.save('variant-' + crypto.randomUUID(), null, spec);
  await mutation.submit(workspaceTask(create), {
   success(saved) {
    listing.update(values => [...values, saved]);
    select({key:selectionKey, id:saved.id});
    setSearch('');
    onSaved?.();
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
  if (!selected || id === 'default' || syncing || dirty) return;
  await mutation.submit(workspaceTask(repository.remove(selected)), {
   success() {
    listing.update(values => values.filter(v => v.id !== id));
    select({key:selectionKey, id:'default'});
    setNaming(null);
    setSearch('');
    try { localStorage.removeItem(cacheKey); } catch { /* Optional. */ }
    onSaved?.();
    notify('PROTO 已删除', 'success');
   },
   failure(error) { notify('删除 PROTO 失败：' + error, 'error'); },
  });
 }
 const removed=draft?.removed_components||[];
 const effective:Definition=resolveInterfaceDefinition({...definition,programs:draft?.programs||definition.programs,visual:selected?.visual?{...definition.visual,...selected.visual}:definition.visual,motors:definition.motors.filter(m=>!removed.includes('motor:'+m.name)).map(m=>({...m,model:draft?.motors[m.name]||m.model})),imus:definition.imus.filter(m=>!removed.includes('imu:'+m.name)),remotes:definition.remotes.filter(m=>!removed.includes('remote:'+m.name))},draft);
 const startName=(mode:'copy'|'rename')=>{cancelName.current=false;setName(mode==='copy'?(draft?.name||'配置')+' 副本':draft?.name||'');setNaming(mode);};
  const nameEditor=<TextField autoFocus fullWidth size="small" label="PROTO 名称" value={name} error={nameTooLong} onChange={e=>setName(e.target.value)} onBlur={()=>void finishName()} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void finishName();}if(e.key==='Escape'){e.stopPropagation();cancelName.current=true;setNaming(null);}}}/>;
 const context=(event:React.MouseEvent,target?:string)=>{
  event.preventDefault();event.stopPropagation();
  if(target&&target!==id){if(dirty||syncing){notify('当前 PROTO 有待保存的修改','warning');return;}choose(target);}
  const bounds=event.currentTarget.getBoundingClientRect();
  setMenu({left:event.clientX||bounds.right,top:event.clientY||bounds.bottom});
 };
 const toolbar=<Box sx={{display:'flex',alignItems:'center',gap:1,minWidth:0}}>
  <Button ref={trigger} aria-label="PROTO" aria-haspopup="dialog" aria-expanded={!!anchor} aria-controls={anchor?'robot-variant-panel':undefined} disabled={!selected} onClick={event=>{setSearch('');setAnchor(event.currentTarget);}} onContextMenu={event=>context(event)} startIcon={<Layers size={17}/>} endIcon={<ChevronDown size={16}/>} sx={{borderRadius:'12px',px:1.5,minWidth:140,maxWidth:240,color:'text.primary',bgcolor:anchor?'action.selected':'action.hover',whiteSpace:'nowrap'}}>
   <Typography component="span" variant="body2" noWrap>{draft?.name||selected?.spec.name||'PROTO'}</Typography>
  </Button>
  {(dirty||syncing||error)&&<Chip size="small" color={error?'error':dirty?'warning':'default'} label={error?'保存失败':syncing?'正在保存':'待保存'}/>}
   <Popover open={!!anchor} anchorEl={anchor} onClose={()=>setAnchor(null)} anchorOrigin={{vertical:'bottom',horizontal:'left'}} transformOrigin={{vertical:'top',horizontal:'left'}} slotProps={{paper:{id:'robot-variant-panel',role:'dialog','aria-label':'PROTO 管理',sx:{mt:1,width:400,maxWidth:'calc(100vw - 32px)',display:'flex',flexDirection:'column',borderRadius:'16px',bgcolor:'background.paper',boxShadow:8,border:'1px solid',borderColor:'divider',overflow:'hidden'}}}}>
    <Box sx={{px:2,pt:2,pb:1.5,display:'flex',alignItems:'center',gap:1,flexShrink:0}}>
     <Typography variant="subtitle1" sx={{fontWeight:600,flex:1}}>PROTO</Typography><Chip size="small" label={variants.length}/>
    </Box>
    <Box sx={{px:2,pb:1.5,flexShrink:0}}><TextField fullWidth size="small" label="搜索 PROTO" value={search} onChange={e=>setSearch(e.target.value)} slotProps={{input:{startAdornment:<InputAdornment position="start"><Search size={18}/></InputAdornment>}}}/></Box>
   <Divider/>
    <List aria-label="PROTO 列表" sx={{p:1,minHeight:0,maxHeight:320,overflowY:'auto'}}>
     {variants.filter(v=>v.spec.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(v=><ListItem key={v.id} disablePadding onContextMenu={event=>context(event,v.id)} sx={{borderRadius:'8px',mb:.5,overflow:'hidden'}} secondaryAction={naming==='rename'&&v.id===id?undefined:<IconButton size="small" aria-label={'管理 PROTO '+v.spec.name} onClick={event=>context(event,v.id)} disabled={syncing}><MoreHorizontal size={18}/></IconButton>}>
       {naming==='rename'&&v.id===id?<Box sx={{p:1,width:'100%'}}>{nameEditor}</Box>:<ListItemButton selected={v.id===id} onClick={()=>choose(v.id)} sx={protoRowStyle}>
       <ProtoRowContent label={v.spec.name} selected={v.id===id} icon={v.id===id?<Check size={20}/>:<Layers size={20}/>}/>
     </ListItemButton>}
    </ListItem>)}
    {!variants.some(v=>v.spec.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()))&&<Typography variant="body2" color="text.secondary" sx={{p:2}}>没有匹配的 PROTO</Typography>}
    </List>
    {naming==='copy'&&<><Divider/><Box sx={{p:1.5}}>{nameEditor}</Box></>}
     <Box component="footer" sx={{p:1,borderTop:1,borderColor:'divider',flexShrink:0}}>
      <ListItemButton aria-haspopup="dialog" disabled={!base||dirty||!!naming||(syncing&&!creating)} onClick={()=>setCreating(true)} sx={protoRowStyle}>
       <ProtoRowContent label="添加 PROTO" icon={<Plus size={20}/>}/>
      </ListItemButton>
    </Box>
   </Popover>
   {creating&&<ProtoCreateDialog variants={variants} busy={syncing} blocked={dirty} onClose={()=>setCreating(false)} onCreate={createVariant}/>}
  <Menu disableRestoreFocus slotProps={{transition:{onExited:()=>{const next=pendingName.current;pendingName.current=null;if(next){setAnchor(trigger.current);startName(next);}}}}} open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined}>
   <MenuItem disabled={!selected||dirty||syncing} onClick={()=>{setMenu(null);pendingName.current='copy';}}><ListItemIcon><Copy size={18}/></ListItemIcon>复制为新 PROTO</MenuItem>
   <MenuItem disabled={id==='default'||syncing} onClick={()=>{setMenu(null);pendingName.current='rename';}}><ListItemIcon><Pencil size={18}/></ListItemIcon>重命名</MenuItem>
   <MenuItem disabled={!selected||id==='default'||dirty||syncing} onClick={()=>void remove()} sx={{color:'error.main'}}><ListItemIcon sx={{color:'inherit'}}><Trash2 size={18}/></ListItemIcon>删除 PROTO</MenuItem>
   {edit.blocked && edit.blocked !== 'conflict' && <MenuItem disabled={syncing || listing.loading}
     onClick={() => { setMenu(null); edit.retry(); }}><ListItemIcon><RefreshCw size={18}/></ListItemIcon>重试同步</MenuItem>}
   <MenuItem disabled={syncing} onClick={()=>{setMenu(null);discard.current = cacheKey; listing.reload();}}><ListItemIcon><RefreshCw size={18}/></ListItemIcon>放弃本地修改并重新载入</MenuItem>
  </Menu>
 </Box>;
 return {id,reload:listing.reload,toolbar,definition:effective,spec:draft,patch,ready:!!selected&&!!draft,modelKey:robotKey(definition)+':'+id+':'+(definition.visual?.source_sha256||definition.visual?.url||''),readOnly:id==='default'||!selected,error,dirty};
}

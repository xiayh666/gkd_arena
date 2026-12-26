import {robotKey} from './robot-definition';
import {resolveInterfaceDefinition} from "./robot-interfaces";
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {Box,Button,Chip,Menu,MenuItem,ListItemIcon,TextField,Popover,Typography,IconButton,List,ListItem,ListItemButton,ListItemText,Divider,InputAdornment} from '@mui/material';
import {Copy,Pencil,RefreshCw,Trash2,ChevronDown,Layers,Check,MoreHorizontal,Plus,Search} from 'lucide-react';
import {DraftWriter} from '../core/DraftWriter';
import {exchange} from '../core/http';
import {useTaskSlot} from '../ui/useTaskSlot';
import {workspaceTask,type Definition,type RobotVariant,type RobotVariantSpec,type DeviceModel} from '../api';
import {useNotifications} from '../ui/notifications';
import ProtoCreateDialog from './ProtoCreateDialog';
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const protoRowStyle={borderRadius:'8px',pr:6,gap:1.5,minHeight:52};
function ProtoRowContent({icon,label,selected=false}:{icon:ReactNode;label:string;selected?:boolean}){
 return <>
  <Box sx={{width:24,display:'grid',placeItems:'center',color:selected?'primary.main':'text.secondary'}}>{icon}</Box>
  <ListItemText primary={label} slotProps={{primary:{variant:'body2',noWrap:true,sx:{fontWeight:selected?600:400}}}}/>
 </>;
}
export function useVariantEditor(definition:Definition,onSaved?:()=>void,models:DeviceModel[]=[],assembling=false){
 const notify=useNotifications();
 const endpoint='definitions/'+encodeURIComponent(robotKey(definition))+'/variants';
 const [variants,setVariants]=useState<RobotVariant[]>([]),[id,setId]=useState(()=>{if(assembling)return 'assembly';try{return localStorage.getItem(endpoint+'.selected')||'default';}catch{return 'default';}}),[draft,setDraft]=useState<RobotVariantSpec|null>(null),[syncing,setSyncing]=useState(false),[error,setError]=useState('');
 const [menu,setMenu]=useState<{left:number;top:number}|null>(null),[naming,setNaming]=useState<'copy'|'rename'|null>(null),[name,setName]=useState(''),[creating,setCreating]=useState(false);
 const pendingName=useRef<'copy'|'rename'|null>(null),trigger=useRef<HTMLButtonElement|null>(null),cancelName=useRef(false);
 const [anchor,setAnchor]=useState<HTMLElement|null>(null),[search,setSearch]=useState('');
 const records=useRef(variants),currentId=useRef(id),pending=useRef(draft),mounted=useRef(true),blocked=useRef(false),conflict=useRef(false),failed=useRef<string|null>(null),flush=useRef(() => {});
 const [writer] = useState(() => new DraftWriter());
 const listing = useTaskSlot(), mutation = useTaskSlot();
 records.current=variants;currentId.current=id;pending.current=draft;
 useEffect(()=>{
  if(assembling&&id==='assembly')try{localStorage.setItem(endpoint+'.selected',id);}catch{/* Optional storage. */}
 },[assembling,id,endpoint]);
 const cacheKey=endpoint+'/'+id;
 const selected=variants.find(v=>v.id===id),base=variants.find(v=>v.id==='default'),dirty=!!selected&&!!draft&&!same(selected.spec,draft);
 const trimmedName=name.trim(),nameTooLong=[...trimmedName].length>64;
 const load = useCallback(async (discard = false) => {
  await listing.start(workspaceTask(exchange<RobotVariant[]>(endpoint)), {
   success(values) {
    setVariants(values);
    if (!values.some(v => v.id === currentId.current)) { setId('default'); setDraft(null); }
    if (discard) setDraft(values.find(v => v.id === currentId.current)?.spec || null);
    setError('');
   },
   failure(error) {
    setError(String(error));
    notify('PROTO 加载失败：' + error, 'error');
   },
  }, 'latest');
 }, [endpoint, notify, listing]);
 useEffect(() => {
  mounted.current = true;
  void load();
  return () => {
   mounted.current = false;
   writer.leave(() => flush.current());
  };
 }, [load, writer]);
 useEffect(()=>{
  if(!selected||draft)return;
  let cached:{revision:string;spec:RobotVariantSpec}|null=null;
  try{cached=JSON.parse(localStorage.getItem(cacheKey)||'null');}catch{/* Optional storage. */}
  if(id==='default'||cached&&(typeof cached.revision!=='string'||!cached.spec||typeof cached.spec.name!=='string'||!cached.spec.colors||!cached.spec.motors||cached.spec.parts&&(!Object.values(cached.spec.parts).every(nodes=>Array.isArray(nodes)&&nodes.every(n=>typeof n==='string')))||![...Object.values(cached.spec.colors),...Object.values(cached.spec.motors)].every(v=>typeof v==='string')))cached=null;
  blocked.current=!!cached&&cached.revision!==selected.revision;conflict.current=blocked.current;
  setDraft(cached?.spec||selected.spec);
  if(blocked.current)setError('配置已更新，本地修改已保留。右键重新载入可放弃本地修改。');
 },[selected,draft,cacheKey]);
 flush.current = () => {
  const variant = records.current.find(v => v.id === currentId.current), snapshot = pending.current;
  if (writer.busy || mutation.busy || blocked.current || !variant || !snapshot ||
      variant.id === 'default' || same(variant.spec, snapshot) || !snapshot.name.trim()) return;
  if (mounted.current) setSyncing(true);
  const path = endpoint + '/' + encodeURIComponent(variant.id);
  writer.save({
   task: workspaceTask(exchange<RobotVariant>(path, 'PUT', {body:{revision:variant.revision, spec:snapshot}})),
   success(saved) {
    records.current = records.current.map(v => v.id === saved.id ? saved : v);
    const latest = pending.current;
    if (same(latest, snapshot)) pending.current = saved.spec;
    try {
     if (same(latest, snapshot)) localStorage.removeItem(endpoint + '/' + saved.id);
     else localStorage.setItem(endpoint + '/' + saved.id, JSON.stringify({revision:saved.revision, spec:latest}));
    } catch { /* Optional storage. */ }
    if (mounted.current) {
     setVariants(records.current);
     setDraft(current => same(current, snapshot) ? saved.spec : current);
     setError('');
     onSaved?.();
    }
   },
   failure(error) {
    blocked.current = true;
    conflict.current = String(error).includes('conflict');
    failed.current = JSON.stringify(snapshot);
    if (mounted.current) {
     setError(String(error));
     notify('自动保存失败：' + error + '，本地修改已保留', 'error');
    }
   },
   settled() { if (mounted.current) setSyncing(false); },
  });
 };
 useEffect(()=>{
  if(!dirty||!draft||!selected)return;
  try{localStorage.setItem(cacheKey,JSON.stringify({revision:selected.revision,spec:draft}));}catch{/* Optional storage. */}
  if(blocked.current&&!conflict.current&&failed.current!==JSON.stringify(draft)){blocked.current=false;}
  if(blocked.current||syncing||naming)return;
  return writer.schedule(650, () => flush.current());
 },[dirty,draft,selected,syncing,naming,cacheKey]);
 useEffect(()=>{
  const leave=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue='';}};
  window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);
 },[dirty]);
  const patch=(value:Partial<RobotVariantSpec>)=>{if(id==='default'){notify('打开 PROTO 管理面板，添加或复制 PROTO 后即可编辑','info');return;}setDraft(d=>{if(!d)return d;const next={...d,...value};if(value.motors||value.entries){const names=new Set([...Object.values(next.motors),...Object.values(next.entries||{}).flatMap(e=>e.motor?[e.motor.model]:[])]);const frozen=[...(next.device_models||[])];for(const name of names){const model=models.find(m=>m.name===name&&m.read_only===false);if(model&&!frozen.some(m=>m.name===name)){const {read_only:_,...definition}=model;frozen.push(definition);}}if(frozen.length)next.device_models=frozen;}return next;});};
 const choose=(next:string)=>{
  if(dirty||syncing){notify('当前 PROTO 有待保存的修改','warning');return;}
  blocked.current=false;conflict.current=false;setId(next);try{localStorage.setItem(endpoint+'.selected',next);}catch{/* Optional storage. */}setDraft(null);setError('');
 };
 const createVariant=async(spec:RobotVariantSpec)=>{
  if(writer.busy||mutation.busy||dirty)throw new Error('当前 PROTO 有待保存的修改');
  setSyncing(true);
  const next='variant-'+crypto.randomUUID();
  const create=exchange<RobotVariant>(endpoint+'/'+next,'PUT',{body:{revision:null,spec}});
  await mutation.start(workspaceTask(create), {
   success(saved) {
    setVariants(v=>[...v,saved]); setId(saved.id);
    try{localStorage.setItem(endpoint+'.selected',saved.id);}catch{/* Optional storage. */}
    setDraft(saved.spec);setError('');setSearch('');onSaved?.();
   },
   failure(error) { throw error; }, // The dialog keeps the name and source on failure.
   settled: () => setSyncing(false),
  });
 };
 const finishName=async()=>{
  if(cancelName.current){cancelName.current=false;return;}
  if(!naming||!trimmedName||nameTooLong||writer.busy||mutation.busy)return;
  if(naming==='rename'){patch({name:trimmedName});setSearch('');setNaming(null);return;}
  if(!draft||dirty)return;
  setNaming(null);
  try{await createVariant({...draft,name:trimmedName});}catch(e){notify('创建 PROTO 失败：'+String(e),'error');}
 };
 const remove=async()=>{
  const target=selected;
  setMenu(null);
  if(!target||target.id==='default'||writer.busy||mutation.busy||dirty)return;
  setSyncing(true);
  const remove=exchange<void>(endpoint+'/'+encodeURIComponent(target.id),'DELETE',{body:{revision:target.revision}});
  await mutation.start(workspaceTask(remove), {
   success() {
    const remaining=records.current.filter(v=>v.id!==target.id);
    records.current=remaining;setVariants(remaining);setId('default');setDraft(null);setNaming(null);setSearch('');setError('');blocked.current=false;conflict.current=false;
    try{localStorage.removeItem(endpoint+'/'+target.id);localStorage.setItem(endpoint+'.selected','default');}catch{/* Optional storage. */}
    onSaved?.();notify('PROTO 已删除','success');
   },
   failure(error) { notify('删除 PROTO 失败：'+String(error),'error'); },
   settled: () => setSyncing(false),
  });
 };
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
   {creating&&<ProtoCreateDialog variants={variants} busy={syncing} blocked={dirty} onClose={()=>{if(mounted.current)setCreating(false);}} onCreate={createVariant}/>}
  <Menu disableRestoreFocus slotProps={{transition:{onExited:()=>{const next=pendingName.current;pendingName.current=null;if(next){setAnchor(trigger.current);startName(next);}}}}} open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined}>
   <MenuItem disabled={!selected||dirty||syncing} onClick={()=>{setMenu(null);pendingName.current='copy';}}><ListItemIcon><Copy size={18}/></ListItemIcon>复制为新 PROTO</MenuItem>
   <MenuItem disabled={id==='default'||syncing} onClick={()=>{setMenu(null);pendingName.current='rename';}}><ListItemIcon><Pencil size={18}/></ListItemIcon>重命名</MenuItem>
   <MenuItem disabled={!selected||id==='default'||dirty||syncing} onClick={()=>void remove()} sx={{color:'error.main'}}><ListItemIcon sx={{color:'inherit'}}><Trash2 size={18}/></ListItemIcon>删除 PROTO</MenuItem>
   <MenuItem disabled={syncing} onClick={()=>{setMenu(null);try{localStorage.removeItem(cacheKey);}catch{/* Optional storage. */}blocked.current=false;conflict.current=false;void load(true);}}><ListItemIcon><RefreshCw size={18}/></ListItemIcon>放弃本地修改并重新载入</MenuItem>
  </Menu>
 </Box>;
 return {id,reload:()=>load(true),toolbar,definition:effective,spec:draft,patch,ready:!!selected&&!!draft,modelKey:robotKey(definition)+':'+id+':'+(definition.visual?.source_sha256||definition.visual?.url||''),readOnly:id==='default'||!selected,error,dirty};
}

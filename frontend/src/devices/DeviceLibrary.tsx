import WorkspaceModes from '../vehicle/WorkspaceModes';
import DeviceCardPreview from './DeviceCardPreview';
import {DevicePreviewModel as DeviceModelViewport} from '../downloads/ModelPreview';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Box,Button,Card,CardActionArea,Chip,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,ListItemIcon,Menu,MenuItem,Stack,TextField,Tooltip,Typography} from '@mui/material';
import {ArrowLeft,LayoutTemplate,Copy,Menu as MenuIcon,Plus,RefreshCw,RotateCcw,Search,Trash2} from 'lucide-react';
import MotorIcon from './MotorIcon';
import ModelWorkspaceLayout from '../models/ModelWorkspaceLayout';
import {loadDeviceLayout,saveDeviceLayout,resetDeviceLayout} from './device-layout';
import type * as Effect from 'effect/Effect';
import type {DeviceModel} from '../api';
import {useTaskSlot} from '../ui/useTaskSlot';
import {workspaceTask} from '../application/workspace';
import type {WorkspaceTransport} from '../core/http';
import {models, restoreBuiltins, protocols, saveModel, deleteModel, details} from './catalog';
import {useNotifications} from '../ui/notifications';
import {deviceSurface,productFor} from './device-products';
import {useRobotPreviewFrame} from '../robots/robot-preview-frame';
import {modelView,useModelStage} from '../models/useModelStage';
import {CardProgress,PreparedView} from '../ui/PreparedView';
import {usePreparedView} from '../ui/usePreparedView';
import {Suspense} from 'react';
import DeviceModelDetails,{type DeviceEditorHandle} from './DeviceModelDetails';
import {modelErrors,type DeviceModelEntry,type ModelDetails,type ProtocolSchema} from './device-models';
import DeviceParameterForm from './DeviceParameterForm';
export type {DeviceModelEntry} from './device-models';
interface Document {models:DeviceModelEntry[]}
interface Props {models:DeviceModel[];selected:string|null;onSelect:(name:string|null)=>void;onModelsChanged:(models:DeviceModel[])=>void}
export default function DeviceLibrary(props:Props){
 const [layout,setLayout]=useState(loadDeviceLayout);
 const [detailTab,setDetailTab]=useState(0);
 const notify=useNotifications(),[document,setDocument]=useState<Document|null>(null),[schemas,setSchemas]=useState<ProtocolSchema[]>([]),[loadError,setLoadError]=useState('');
 const [query,setQuery]=useState(''),[sourceFilter,setSourceFilter]=useState('all'),[protocolFilter,setProtocolFilter]=useState('all');
 const [menu,setMenu]=useState<{left:number;top:number;name:string|null}|null>(null),[creating,setCreating]=useState(false),[name,setName]=useState(''),[source,setSource]=useState(''),[busy,setBusy]=useState(false);
 const [newDefinition,setNewDefinition]=useState<DeviceModel|null>(null),[newParameters,setNewParameters]=useState('{}');
 const newErrors=newDefinition?modelErrors(newDefinition,schemas.find(s=>s.id===newDefinition.protocol),newParameters):{};
 const patchNew=(patch:Partial<DeviceModel>)=>{setNewDefinition(d=>d?{...d,...patch}:d);if(patch.parameters)setNewParameters(JSON.stringify(patch.parameters,null,2));};
 const [deleting,setDeleting]=useState<{entry:DeviceModelEntry;details:ModelDetails}|null>(null),[discarding,setDiscarding]=useState(false);
 const current=useRef(props);current.current=props;
 const mounted=useRef(true),pending=useRef<(()=>void)|null>(null),editor=useRef<DeviceEditorHandle>(null);
 const entries=document?.models||props.models.map(({read_only,...definition})=>({definition,revision:'',read_only:read_only??true}));
 const sources=[...entries.map(e=>e.definition),...schemas.map(s=>s.example).filter(e=>!entries.some(v=>v.definition.name===e.name))];
 const entriesRef=useRef(entries);entriesRef.current=entries;
 const update=useCallback((entries:DeviceModelEntry[])=>{if(!mounted.current)return;setDocument({models:entries});current.current.onModelsChanged(entries.map(e=>({...e.definition,read_only:e.read_only})));},[]);
 const listing = useTaskSlot(), schema = useTaskSlot(), edit = useTaskSlot();
 const received = useCallback((entries:DeviceModelEntry[]) => {
  update(entries);
  setLoadError('');
  window.dispatchEvent(new Event('arena-device-details-refresh'));
 }, [update]);
 const reload = useCallback((initial = false) => listing.start(workspaceTask(models), {
  success: received,
  failure: error => initial ? setLoadError(String(error)) : notify('设备型号加载失败：' + error, 'error'),
 }, 'latest'), [listing, received, notify]);
 const loadSchemas = useCallback(() => schema.start(workspaceTask(protocols), {
  success: setSchemas,
  failure: error => notify('协议加载失败：' + error, 'error'),
 }, 'latest'), [schema, notify]);
 useEffect(() => {
  mounted.current = true;
  void reload(true);
  void loadSchemas();
  return () => { mounted.current = false; };
 }, [reload, loadSchemas]);
 const refresh = useCallback(() => {
  if (!schemas.length) void loadSchemas();
  if (editor.current?.dirty || editor.current?.saving) {
   notify('本地修改尚未同步，草稿已保留', 'info');
   return;
  }
  void reload();
 }, [reload, loadSchemas, notify, schemas.length]);
 useEffect(() => {
  window.addEventListener('arena-device-models-refresh', refresh);
  return () => window.removeEventListener('arena-device-models-refresh', refresh);
 }, [refresh]);
 const view=usePreparedView({
  selected:props.selected,plan:modelView,onOpen:props.onSelect,onBack:()=>props.onSelect(null),
  onError:message=>notify(message,'error'),
 });
 const {id,stage,retained,ready,preparation}=useModelStage(view,deviceSurface);
 const entry=entries.find(e=>e.definition.name===id),product=entry?productFor(entry.definition):undefined;
 const failed=useCallback((message:string)=>preparation?.onLoadError(message),[preparation]);
 useEffect(()=>{
  if(!preparation)return;
  if(loadError&&!document)failed(loadError);
  else if(document&&!entry)failed('设备型号不存在');
  else if(document&&entry&&!product)ready();
 },[preparation,document,loadError,entry,product,ready,failed]);
 const context=(event:React.MouseEvent,name:string|null)=>{event.preventDefault();event.stopPropagation();setMenu({left:event.clientX,top:event.clientY,name});};
 const target=entries.find(e=>e.definition.name===menu?.name),blockedEdit=!!editor.current?.dirty||!!editor.current?.saving;
 function submit<A>(task: Effect.Effect<A, Error, WorkspaceTransport>, success: (value:A) => void, label: string) {
  if (edit.busy) return;
  setBusy(true);
  return edit.start(workspaceTask(task), {
   success, failure: error => notify(label + '：' + error, 'error'), settled: () => setBusy(false),
  });
 }
 const create = () => {
  const original = source ? sources.find(e => e.name === source) : newDefinition;
  if (!original) return;
  const definition = {...original, name, product_key:productFor(original)?.key};
  return submit(saveModel(definition, null), saved => {
   update([...entriesRef.current, saved]);
   setCreating(false);
   view.open(saved.definition.name);
  }, '创建型号失败');
 };
 const prepareDelete = (entry: DeviceModelEntry) => submit(details(entry.definition.name),
  details => setDeleting({entry, details}), '无法查询使用情况');
 const remove = () => {
  if (!deleting) return;
  const {entry} = deleting;
  return submit(deleteModel(entry), () => {
   update(entriesRef.current.filter(e => e.definition.name !== entry.definition.name));
   setDeleting(null);
   if (current.current.selected === entry.definition.name) current.current.onSelect(null);
  }, '删除型号失败');
 };
 const reloadEditor = (discard: boolean) => submit(models, entries => {
  received(entries);
  if (current.current.selected !== props.selected) return;
  const latest = entries.find(e => e.definition.name === props.selected);
  if (latest) {
   if (discard) editor.current?.discard(latest);
   else editor.current?.retry(latest);
  }
  setDiscarding(false);
 }, '重新加载失败');
 const createFrom=(source='')=>{setSource(source);setName('');setNewDefinition(source?null:{name:'',protocol:'',command_mode:'torque',command_limit:NaN,reduction:NaN,torque_nm_at_limit:null,parameter_source:'',parameters:{}});setNewParameters('{}');setCreating(true);};
 const filtered=entries.filter(e=>(e.definition.name+' '+(productFor(e.definition)?.manufacturer||'')).toLowerCase().includes(query.toLowerCase())&&(sourceFilter==='all'||e.read_only===(sourceFilter==='builtin'))&&(protocolFilter==='all'||e.definition.protocol===protocolFilter));
 return <Box aria-label="设备型号库" sx={{flex:1,minHeight:0,display:'flex',flexDirection:'column'}} onContextMenu={event=>{if(!props.selected)context(event,null);}}>
  {!props.selected&&<Box className="page-content" sx={{overflow:'auto',flex:1}}>
   <Stack direction="row" spacing={1.5} sx={{mb:2,alignItems:'center',flexWrap:'wrap',gap:1}}>
    <WorkspaceModes view="motors"/>
    <TextField size="small" placeholder="搜索电机型号" aria-label="搜索电机型号" value={query} onChange={e=>setQuery(e.target.value)} slotProps={{input:{startAdornment:<Search size={18} style={{marginRight:8}}/>}}} sx={{minWidth:220,mr:'auto!important'}}/>
    <TextField select size="small" label="来源" value={sourceFilter} onChange={e=>setSourceFilter(e.target.value)} sx={{width:120}}><MenuItem value="all">全部</MenuItem><MenuItem value="builtin">内置</MenuItem><MenuItem value="custom">自定义</MenuItem></TextField>
    <TextField select size="small" label="协议筛选" value={protocolFilter} onChange={e=>setProtocolFilter(e.target.value)} sx={{width:175}}><MenuItem value="all">全部协议</MenuItem>{schemas.map(s=><MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}</TextField>
    <Tooltip title="刷新"><IconButton aria-label="刷新设备型号" onClick={refresh}><RefreshCw size={20}/></IconButton></Tooltip>
   </Stack>
   {loadError&&<Typography color="error">{loadError}</Typography>}
   <Box className="card-grid" sx={{gridTemplateColumns:'repeat(auto-fill,minmax(min(100%,320px),1fr))'}}>{filtered.map(e=><DeviceCard key={e.definition.name} entry={e} opening={view.opening===e.definition.name} onOpen={()=>view.open(e.definition.name)} onContextMenu={event=>context(event,e.definition.name)}/>)}</Box>
   {!filtered.length&&document&&<Typography color="text.secondary" sx={{p:4,textAlign:'center'}}>没有符合条件的型号</Typography>}
  </Box>}
  <PreparedView view={view} label="设备" stageRef={stage} retained={retained}
    data-robot-preparing={!!view.opening||undefined} data-robot-surface={view.visible&&id?deviceSurface(id):undefined}>
   <Box sx={{height:64,flexShrink:0,display:'flex',alignItems:'center',gap:1,px:1.5,borderBottom:'1px solid',borderColor:'divider',bgcolor:'background.paper'}}>
    <Tooltip title="返回设备"><IconButton aria-label="返回设备" onClick={()=>props.onSelect(null)}><ArrowLeft size={22}/></IconButton></Tooltip>
    <Tooltip title="型号菜单"><IconButton aria-label="型号菜单" onClick={event=>context(event,id)}><MenuIcon size={21}/></IconButton></Tooltip>
    <Typography data-robot-caption variant="subtitle1" sx={{ml:1,fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',flexShrink:1}}>{id}</Typography>
    <Stack direction="row" role="tablist" aria-label="型号详情" sx={{ml:'auto',gap:1,pl:2,minWidth:0,overflowX:'auto',flexShrink:0}}>{['参数','使用情况','修订记录','资料'].map((label,index)=><Button key={label} role="tab" aria-selected={detailTab===index} variant={detailTab===index?'contained':'text'} disableElevation onClick={()=>setDetailTab(index)} sx={{minWidth:72,whiteSpace:'nowrap'}}>{label}</Button>)}</Stack>
   </Box>
   <ModelWorkspaceLayout model={layout} onModelChange={saveDeviceLayout} label="电机可停靠工作区" panels={{
    model:<Box onContextMenu={event=>{event.preventDefault();event.stopPropagation();}} sx={{height:'100%',minWidth:0}}>{product&&document?<Suspense fallback={<LinearProgress aria-label="正在加载编辑器"/>}><DeviceModelViewport key={id+':'+product.model} url={product.model} onReady={ready} onError={failed} onDefer={preparation?.onDefer}/></Suspense>:<Box sx={{display:'grid',placeContent:'center',height:'100%',textAlign:'center',gap:2,color:'text.secondary'}}><Box sx={{mx:'auto'}}><MotorIcon size={48}/></Box><Typography>尚未关联已核实的三维模型</Typography></Box>}</Box>,
    properties:<Box sx={{height:'100%',minHeight:0,overflow:'hidden'}}>{view.visible&&document&&entry&&<DeviceModelDetails tab={detailTab} key={entry.definition.name} ref={editor} entry={entry} schemas={schemas} onSaved={saved=>update(entriesRef.current.map(e=>e.definition.name===saved.definition.name?saved:e))}/>}</Box>
   }}/>

  </PreparedView>
  <Menu open={!!menu} onClose={()=>setMenu(null)} disableRestoreFocus anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined} slotProps={{transition:{onExited:()=>{pending.current?.();pending.current=null;}}}}>
   {props.selected&&<MenuItem onClick={()=>{setMenu(null);setLayout(resetDeviceLayout());}}><ListItemIcon><LayoutTemplate size={18}/></ListItemIcon>恢复默认布局</MenuItem>}
   <MenuItem disabled={!document||!schemas.length||busy||blockedEdit} onClick={()=>{pending.current=()=>createFrom();setMenu(null);}}><ListItemIcon><Plus size={18}/></ListItemIcon>新建型号</MenuItem>
   <MenuItem disabled={!target||busy||blockedEdit||!document} onClick={()=>{pending.current=()=>createFrom(target!.definition.name);setMenu(null);}}><ListItemIcon><Copy size={18}/></ListItemIcon>复制为新型号</MenuItem>
   <MenuItem disabled={!props.selected||busy||!!editor.current?.saving} onClick={()=>{setMenu(null);if(editor.current?.dirty||editor.current?.blocked){pending.current=()=>setDiscarding(true);}else void reloadEditor(true);}}><ListItemIcon><RefreshCw size={18}/></ListItemIcon>重新加载型号</MenuItem>
   {editor.current?.blocked&&<MenuItem disabled={busy} onClick={()=>{setMenu(null);void reloadEditor(false);}}><ListItemIcon><RotateCcw size={18}/></ListItemIcon>以当前草稿重试</MenuItem>}
   <MenuItem disabled={!document||!target||busy||blockedEdit} onClick={()=>{pending.current=()=>void prepareDelete(target!);setMenu(null);}}><ListItemIcon><Trash2 size={18}/></ListItemIcon>删除型号</MenuItem>
   <MenuItem disabled={!document||busy||blockedEdit} onClick={()=>{setMenu(null);void submit(restoreBuiltins, update, '恢复失败');}}><ListItemIcon><RotateCcw size={18}/></ListItemIcon>恢复内置型号</MenuItem>
  </Menu>
  <Dialog open={creating} onClose={()=>{if(!busy)setCreating(false);}} maxWidth={false} slotProps={{paper:{sx:{width:760,height:640,maxWidth:'calc(100vw - 48px)',borderRadius:'12px','& .MuiOutlinedInput-root':{borderRadius:'8px'}}}}}><DialogTitle>{source?'复制为新型号':'新建电机型号'}</DialogTitle><DialogContent dividers sx={{overflowY:'auto'}}><Stack spacing={2} sx={{pt:1}}><TextField autoFocus label="型号名称" value={name} disabled={busy} onChange={e=>setName(e.target.value)}/>{source?<TextField select label="基于型号" value={source} disabled={busy} onChange={e=>setSource(e.target.value)}>{sources.map(e=><MenuItem key={e.name} value={e.name}>{e.name}</MenuItem>)}</TextField>:newDefinition&&<DeviceParameterForm blankProtocol draft={newDefinition} parameters={newParameters} readOnly={busy} schemas={schemas} errors={{}} patch={patchNew} raw={value=>{setNewParameters(value);try{const parameters=JSON.parse(value);if(parameters&&!Array.isArray(parameters)&&typeof parameters==='object')setNewDefinition(d=>d?{...d,parameters}:d);}catch{/* Keep incomplete JSON locally. */}}}/>}</Stack></DialogContent><DialogActions><Button disabled={busy} onClick={()=>setCreating(false)}>取消</Button><Button variant="contained" disabled={busy||(!source&&Object.keys(newErrors).length>0)||!/^[a-zA-Z0-9_.-]{1,64}$/.test(name)||entries.some(e=>e.definition.name===name)} onClick={()=>void create()}>创建</Button></DialogActions></Dialog>
  <Dialog open={!!deleting} onClose={()=>{if(!busy)setDeleting(null);}} maxWidth="sm" fullWidth slotProps={{paper:{sx:{borderRadius:'12px'}}}}><DialogTitle>删除电机型号</DialogTitle><DialogContent dividers><Typography>删除 {deleting?.entry.definition.name}？</Typography><Typography sx={{mt:2}} color="text.secondary">{deleting?.details.usage_available?`有 ${deleting.details.usage.length} 个组件引用。`:'当前存储模式不提供全局引用统计。'}已有机器人和场景保留各自使用的参数修订。{deleting?.entry.read_only?'可通过目录菜单恢复内置型号。':''}</Typography></DialogContent><DialogActions><Button disabled={busy} onClick={()=>setDeleting(null)}>取消</Button><Button color="error" disabled={busy} onClick={()=>void remove()}>删除</Button></DialogActions></Dialog>
  <Dialog open={discarding} onClose={()=>setDiscarding(false)} maxWidth="sm" fullWidth slotProps={{paper:{sx:{borderRadius:'12px'}}}}><DialogTitle>重新加载型号</DialogTitle><DialogContent dividers>将丢弃此型号尚未同步的本地草稿，读取服务器中的最新修订。</DialogContent><DialogActions><Button onClick={()=>setDiscarding(false)}>取消</Button><Button disabled={busy} onClick={()=>void reloadEditor(true)}>丢弃草稿并重新加载</Button></DialogActions></Dialog>
 </Box>;
}
function DeviceCard({entry,opening,onOpen,onContextMenu}:{entry:DeviceModelEntry;opening:boolean;onOpen:()=>void;onContextMenu:(event:React.MouseEvent)=>void}){
 const key=deviceSurface(entry.definition.name),frame=useRobotPreviewFrame(key),product=productFor(entry.definition);
 return <Card elevation={0} onContextMenu={onContextMenu} sx={{border:0,position:'relative',bgcolor:'background.default'}}><CardActionArea aria-label={entry.definition.name} aria-busy={opening} onClick={onOpen}>
  <Box data-robot-surface={key} data-robot-preview-model={frame?.model} data-robot-poster={frame?.image} onDragStartCapture={event=>event.preventDefault()} sx={{height:360,position:'relative',overflow:'hidden',userSelect:'none'}}>
   {product?<DeviceCardPreview key={product.key} url={product.model} name={entry.definition.name} frame={frame?.image}/>:<Box sx={{display:'grid',placeContent:'center',height:'70%',color:'text.secondary'}}><MotorIcon size={56}/></Box>}
   <Box sx={{position:'absolute',inset:0,background:'linear-gradient(180deg,transparent 64%,rgba(255,251,255,.65) 80%,#fffbff 100%)',pointerEvents:'none'}}/>
   <Box data-robot-caption sx={{position:'absolute',bottom:25,left:16,right:16,textAlign:'center'}}><Typography variant="h5" sx={{fontWeight:700}}>{entry.definition.name}</Typography><Typography variant="caption" color="text.secondary">{product?.manufacturer||'产品型号待确认'} · {entry.read_only?'内置':'自定义'}</Typography></Box>
  </Box>
 </CardActionArea>{opening&&<CardProgress label={'正在加载 '+entry.definition.name}/>}</Card>;
}

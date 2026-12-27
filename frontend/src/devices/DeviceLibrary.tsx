import {CardMenuTrigger,DropDownIcon,menuPosition} from '../ui/menu-trigger';
import WorkspaceModes from '../vehicle/WorkspaceModes';
import DeviceCardPreview from './DeviceCardPreview';
import {DevicePreviewModel as DeviceModelViewport} from '../downloads/ModelPreview';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Box,Button,Card,CardActionArea,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,ListItemIcon,Menu,MenuItem,Stack,TextField,Tooltip,Typography} from '@mui/material';
import {ChevronLeft,LayoutTemplate,Copy,Plus,RefreshCw,RotateCcw,Search,Trash2} from 'lucide-react';
import MotorIcon from './MotorIcon';
import ModelWorkspaceLayout from '../models/ModelWorkspaceLayout';
import {loadDeviceLayout,saveDeviceLayout,resetDeviceLayout} from './device-layout';
import type {DeviceModel} from '../api';
import {listen} from '../core/lifetime';
import {useScoped} from '../ui/useScoped';
import {useDeviceLibrary} from './useDeviceLibrary';
import {useNotifications} from '../ui/notifications';
import {deviceSurface,productFor} from './device-products';
import {usePreviewFrame} from '../models/usePreviewFrame';
import {modelView,useModelStage} from '../models/useModelStage';
import {CardProgress,PreparedView} from '../ui/PreparedView';
import {usePreparedView} from '../ui/usePreparedView';
import {Suspense} from 'react';
import DeviceModelDetails,{type DeviceEditorHandle} from './DeviceModelDetails';
import type {DeviceModelEntry, ModelDetails} from './device-models';
import {blankModel, editParameters, formErrors, newModelNameError, patchModel} from './editing';
import DeviceParameterForm from './DeviceParameterForm';
export type {DeviceModelEntry} from './device-models';
interface Props {models:DeviceModel[];selected:string|null;onSelect:(name:string|null)=>void}
export default function DeviceLibrary(props:Props){
 const [layout,setLayout]=useState(loadDeviceLayout);
 const [detailTab,setDetailTab]=useState(0);
 const notify = useNotifications();
 const library = useDeviceLibrary(props.selected);
 const {entries: loaded, schemas, loadError, busy, detailsRevision, refresh:refreshLibrary} = library;
 const [query,setQuery]=useState(''),[sourceFilter,setSourceFilter]=useState('all'),[protocolFilter,setProtocolFilter]=useState('all');
 const [menu,setMenu]=useState<{left:number;top:number;name:string|null}|null>(null),[creating,setCreating]=useState(false),[name,setName]=useState(''),[source,setSource]=useState('');
 const [newModel,setNewModel]=useState(blankModel);
 const newErrors=creating&&!source?formErrors(newModel,schemas):{};
 const [deleting,setDeleting]=useState<{entry:DeviceModelEntry;details:ModelDetails}|null>(null),[discarding,setDiscarding]=useState(false);
 const pending = useRef<(() => void) | null>(null);
 const editor = useRef<DeviceEditorHandle>(null);
 const entries = loaded ?? props.models.map(({read_only, ...definition}) => ({definition, revision:'', read_only:read_only ?? true}));
 const sources = [...entries.map(e => e.definition), ...schemas.map(s => s.example).filter(e => !entries.some(v => v.definition.name === e.name))];
 const refresh = useCallback(() => refreshLibrary(!!editor.current?.dirty || !!editor.current?.saving), [refreshLibrary]);
 useScoped(() => listen(window, 'arena-device-models-refresh', refresh), [refresh]);
 const view=usePreparedView({
  selected:props.selected,plan:modelView,onOpen:props.onSelect,onBack:()=>props.onSelect(null),
  onError:message=>notify(message,'error'),
 });
 const {id,stage,retained,ready,preparation}=useModelStage(view,deviceSurface);
 const entry=entries.find(e=>e.definition.name===id),product=entry?productFor(entry.definition):undefined;
 const failed=useCallback((message:string)=>preparation?.onLoadError(message),[preparation]);
 useEffect(()=>{
  if(!preparation)return;
  if(loadError&&!loaded)failed(loadError);
  else if(loaded&&!entry)failed('设备型号不存在');
  else if(loaded&&entry&&!product)ready();
 },[preparation,loaded,loadError,entry,product,ready,failed]);
 const context=(event:React.MouseEvent,name:string|null)=>{event.preventDefault();event.stopPropagation();setMenu({...menuPosition(event),name});};
 const target=entries.find(e=>e.definition.name===menu?.name),blockedEdit=!!editor.current?.dirty||!!editor.current?.saving;
 const create = () => {
  const original = source ? sources.find(e => e.name === source) : newModel.draft;
  if (!original) return;
  library.create({...original, name, product_key:productFor(original)?.key}, saved => {
   setCreating(false);
   view.open(saved.definition.name);
  });
 };
 const prepareDelete = (entry: DeviceModelEntry) => library.inspect(entry, details => setDeleting({entry, details}));
 const remove = () => {
  if (!deleting) return;
  library.remove(deleting.entry, name => {
   setDeleting(null);
   if (props.selected === name) props.onSelect(null);
  });
 };
 const reloadEditor = (action: 'refresh' | 'discard' | 'retry') => library.reload(entries => {
  const latest = entries.find(e => e.definition.name === props.selected);
  if (latest && editor.current) {
   if (action === 'retry') editor.current.retry(latest);
   else if (action === 'discard' || !editor.current.dirty) editor.current.discard(latest);
  }
  setDiscarding(false);
 });
 const createFrom=(source='')=>{setSource(source);setName('');setNewModel(blankModel());setCreating(true);};
 const filtered=entries.filter(e=>(e.definition.name+' '+(productFor(e.definition)?.manufacturer||'')).toLowerCase().includes(query.toLowerCase())&&(sourceFilter==='all'||e.read_only===(sourceFilter==='builtin'))&&(protocolFilter==='all'||e.definition.protocol===protocolFilter));
 return <Box aria-label="设备型号库" sx={{flex:1,minHeight:0,display:'flex',flexDirection:'column'}} onContextMenu={event=>{
   if(!props.selected && !(event.target as HTMLElement).closest('input,textarea,button,[role="combobox"],[role="dialog"]'))context(event,null);
  }}>
  {!props.selected&&<Box className="page-content" sx={{overflow:'auto',flex:1}}>
   <Stack direction="row" spacing={1.5} sx={{mb:2,alignItems:'center',flexWrap:'wrap',gap:1}}>
    <WorkspaceModes view="motors"/>
    <TextField size="small" placeholder="搜索电机型号" aria-label="搜索电机型号" value={query} onChange={e=>setQuery(e.target.value)} slotProps={{input:{startAdornment:<Search size={18} style={{marginRight:8}}/>}}} sx={{minWidth:220,mr:'auto!important'}}/>
    <TextField select size="small" label="来源" value={sourceFilter} onChange={e=>setSourceFilter(e.target.value)} sx={{width:120}}><MenuItem value="all">全部</MenuItem><MenuItem value="builtin">内置</MenuItem><MenuItem value="custom">自定义</MenuItem></TextField>
    <TextField select size="small" label="协议筛选" value={protocolFilter} onChange={e=>setProtocolFilter(e.target.value)} sx={{width:175}}><MenuItem value="all">全部协议</MenuItem>{schemas.map(s=><MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}</TextField>
    <Button color="inherit" aria-haspopup="menu" aria-expanded={!!menu && !menu.name} onClick={event=>context(event,null)}
      endIcon={<DropDownIcon open={!!menu && !menu.name}/>} sx={{px:1.25,borderRadius:'8px',bgcolor:menu&&!menu.name?'action.selected':undefined}}>型号库</Button>
    <Tooltip title="刷新"><IconButton aria-label="刷新设备型号" onClick={refresh}><RefreshCw size={20}/></IconButton></Tooltip>
   </Stack>
   {loadError&&<Typography color="error">{loadError}</Typography>}
   <Box className="card-grid" sx={{gridTemplateColumns:'repeat(auto-fill,minmax(min(100%,320px),1fr))'}}>{filtered.map(e=><DeviceCard key={e.definition.name} entry={e} opening={view.opening===e.definition.name} onOpen={()=>view.open(e.definition.name)} onContextMenu={event=>context(event,e.definition.name)}/>)}</Box>
   {!filtered.length&&loaded&&<Typography color="text.secondary" sx={{p:4,textAlign:'center'}}>没有符合条件的型号</Typography>}
  </Box>}
  <PreparedView view={view} label="设备" stageRef={stage} retained={retained}
    data-robot-preparing={!!view.opening||undefined} data-robot-surface={view.visible&&id?deviceSurface(id):undefined}>
   <Box sx={{height:64,flexShrink:0,display:'flex',alignItems:'center',gap:1,px:1.5,borderBottom:'1px solid',borderColor:'divider',bgcolor:'background.paper'}}>
    <Tooltip title="返回设备"><IconButton aria-label="返回设备" onClick={()=>props.onSelect(null)}><ChevronLeft size={22}/></IconButton></Tooltip>
    <Button color="inherit" aria-label="型号菜单" aria-haspopup="menu" aria-expanded={!!menu} onClick={event=>context(event,id)}
      endIcon={<DropDownIcon open={!!menu}/>} sx={{px:1.25,borderRadius:'8px',maxWidth:300,color:'text.primary',bgcolor:menu?'action.selected':undefined}}>
      <Typography data-robot-caption noWrap variant="subtitle1" sx={{fontWeight:600}}>{id}</Typography>
    </Button>
    <Stack direction="row" role="tablist" aria-label="型号详情" sx={{ml:'auto',gap:1,pl:1,minWidth:0,overflowX:'auto'}}>{['参数','使用情况','修订记录','资料'].map((label,index)=><Button key={label} role="tab" aria-selected={detailTab===index} variant={detailTab===index?'contained':'text'} disableElevation onClick={()=>setDetailTab(index)} sx={{minWidth:72,whiteSpace:'nowrap'}}>{label}</Button>)}</Stack>
   </Box>
   <ModelWorkspaceLayout model={layout} onModelChange={saveDeviceLayout} label="电机可停靠工作区" panels={{
    model:<Box onContextMenu={event=>{event.preventDefault();event.stopPropagation();}} sx={{height:'100%',minWidth:0}}>{product&&loaded?<Suspense fallback={<LinearProgress aria-label="正在加载编辑器"/>}><DeviceModelViewport key={id+':'+product.model} url={product.model} onReady={ready} onError={failed} onDefer={preparation?.onDefer}/></Suspense>:<Box sx={{display:'grid',placeContent:'center',height:'100%',textAlign:'center',gap:2,color:'text.secondary'}}><Box sx={{mx:'auto'}}><MotorIcon size={48}/></Box><Typography>尚未关联已核实的三维模型</Typography></Box>}</Box>,
    properties:<Box sx={{height:'100%',minHeight:0,overflow:'hidden'}}>{view.visible&&loaded&&entry&&<DeviceModelDetails tab={detailTab} key={entry.definition.name} ref={editor} entry={entry} schemas={schemas} detailsRevision={detailsRevision} onSaved={library.saved}/>}</Box>
   }}/>

  </PreparedView>
  <Menu open={!!menu} onClose={()=>setMenu(null)} disableRestoreFocus anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined} slotProps={{transition:{onExited:()=>{pending.current?.();pending.current=null;}}}}>
   {!menu?.name && <MenuItem disabled={!loaded||!schemas.length||busy} onClick={()=>{pending.current=()=>createFrom();setMenu(null);}}>
    <ListItemIcon><Plus size={17}/></ListItemIcon>新建型号
   </MenuItem>}
   {!menu?.name && <MenuItem disabled={!loaded||busy} onClick={()=>{setMenu(null);library.restore();}}>
    <ListItemIcon><RotateCcw size={17}/></ListItemIcon>恢复内置型号
   </MenuItem>}
   {props.selected && editor.current?.blocked && <MenuItem disabled={busy} onClick={()=>{setMenu(null);reloadEditor('retry');}}>
    <ListItemIcon><RotateCcw size={17}/></ListItemIcon>以当前草稿重试
   </MenuItem>}
   {target && <MenuItem disabled={busy||blockedEdit||!loaded} onClick={()=>{pending.current=()=>createFrom(target.definition.name);setMenu(null);}}>
    <ListItemIcon><Copy size={17}/></ListItemIcon>复制为新型号
   </MenuItem>}
   {props.selected && <MenuItem disabled={busy||!!editor.current?.saving} onClick={()=>{
    setMenu(null);
    if(editor.current?.dirty||editor.current?.blocked)pending.current=()=>setDiscarding(true);
    else reloadEditor('refresh');
   }}><ListItemIcon><RefreshCw size={17}/></ListItemIcon>重新加载型号</MenuItem>}
   {props.selected && <MenuItem onClick={()=>{setMenu(null);setLayout(resetDeviceLayout());}}>
    <ListItemIcon><LayoutTemplate size={17}/></ListItemIcon>恢复默认布局
   </MenuItem>}
   {target && <MenuItem disabled={!loaded||busy||blockedEdit} sx={{color:'error.main'}} onClick={()=>{pending.current=()=>prepareDelete(target);setMenu(null);}}>
    <ListItemIcon><Trash2 size={17}/></ListItemIcon>删除型号
   </MenuItem>}
  </Menu>
  <Dialog open={creating} onClose={()=>{if(!busy)setCreating(false);}} maxWidth={false} slotProps={{paper:{sx:{width:760,height:640,maxWidth:'calc(100vw - 48px)',borderRadius:'12px','& .MuiOutlinedInput-root':{borderRadius:'8px'}}}}}><DialogTitle>{source?'复制为新型号':'新建电机型号'}</DialogTitle><DialogContent dividers sx={{overflowY:'auto'}}><Stack spacing={2} sx={{pt:1}}><TextField autoFocus label="型号名称" value={name} disabled={busy} onChange={e=>setName(e.target.value)}/>{source?<TextField select label="基于型号" value={source} disabled={busy} onChange={e=>setSource(e.target.value)}>{sources.map(e=><MenuItem key={e.name} value={e.name}>{e.name}</MenuItem>)}</TextField>:<DeviceParameterForm blankProtocol {...newModel} readOnly={busy} schemas={schemas} errors={{}}
    patch={fields=>setNewModel(previous=>patchModel(previous,fields))}
    raw={text=>setNewModel(previous=>editParameters(previous.draft,text))}
   />}</Stack></DialogContent><DialogActions><Button disabled={busy} onClick={()=>setCreating(false)}>取消</Button><Button variant="contained" disabled={busy||(!source&&Object.keys(newErrors).length>0)||!!newModelNameError(name,entries)} onClick={create}>创建</Button></DialogActions></Dialog>
  <Dialog open={!!deleting} onClose={()=>{if(!busy)setDeleting(null);}} maxWidth="sm" fullWidth slotProps={{paper:{sx:{borderRadius:'12px'}}}}><DialogTitle>删除电机型号</DialogTitle><DialogContent dividers><Typography>删除 {deleting?.entry.definition.name}？</Typography><Typography sx={{mt:2}} color="text.secondary">{deleting?.details.usage_available?`有 ${deleting.details.usage.length} 个组件引用。`:'当前存储模式不提供全局引用统计。'}已有机器人和场景保留各自使用的参数修订。{deleting?.entry.read_only?'可在型号库中恢复内置型号。':''}</Typography></DialogContent><DialogActions><Button disabled={busy} onClick={()=>setDeleting(null)}>取消</Button><Button color="error" disabled={busy} onClick={remove}>删除</Button></DialogActions></Dialog>
  <Dialog open={discarding} onClose={()=>setDiscarding(false)} maxWidth="sm" fullWidth slotProps={{paper:{sx:{borderRadius:'12px'}}}}><DialogTitle>重新加载型号</DialogTitle><DialogContent dividers>将丢弃此型号尚未同步的本地草稿，读取服务器中的最新修订。</DialogContent><DialogActions><Button onClick={()=>setDiscarding(false)}>取消</Button><Button disabled={busy} onClick={()=>reloadEditor('discard')}>丢弃草稿并重新加载</Button></DialogActions></Dialog>
 </Box>;
}
function DeviceCard({entry,opening,onOpen,onContextMenu}:{entry:DeviceModelEntry;opening:boolean;onOpen:()=>void;onContextMenu:(event:React.MouseEvent)=>void}){
 const key=deviceSurface(entry.definition.name),frame=usePreviewFrame(key),product=productFor(entry.definition);
 return <Card elevation={0} onContextMenu={onContextMenu} sx={{border:0,position:'relative',bgcolor:'background.default'}}><CardActionArea aria-label={entry.definition.name} aria-busy={opening} onClick={onOpen}>
  <Box data-robot-surface={key} data-robot-preview-model={frame?.model} data-robot-poster={frame?.image} onDragStartCapture={event=>event.preventDefault()} sx={{height:360,position:'relative',overflow:'hidden',userSelect:'none'}}>
   {product?<DeviceCardPreview key={product.key} url={product.model} name={entry.definition.name} frame={frame?.image}/>:<Box sx={{display:'grid',placeContent:'center',height:'70%',color:'text.secondary'}}><MotorIcon size={56}/></Box>}
   <Box sx={{position:'absolute',inset:0,background:'linear-gradient(180deg,transparent 64%,rgba(255,251,255,.65) 80%,#fffbff 100%)',pointerEvents:'none'}}/>
   <Box data-robot-caption sx={{position:'absolute',bottom:25,left:16,right:16,textAlign:'center'}}><Typography variant="h5" sx={{fontWeight:700}}>{entry.definition.name}</Typography><Typography variant="caption" color="text.secondary">{product?.manufacturer||'产品型号待确认'} · {entry.read_only?'内置':'自定义'}</Typography></Box>
  </Box>
 </CardActionArea><CardMenuTrigger label="管理型号" target={entry.definition.name} onClick={onContextMenu}/>{opening&&<CardProgress label={'正在加载 '+entry.definition.name}/>}</Card>;
}

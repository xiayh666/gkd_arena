import {useCallback,useEffect,useRef,useState} from 'react';
import {Box,Button,Card,CardActionArea,Chip,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,ListItemIcon,Menu,MenuItem,Skeleton,Stack,TextField,Tooltip,Typography} from '@mui/material';
import {ArrowLeft,LayoutTemplate,Copy,Menu as MenuIcon,Plus,RefreshCw,RotateCcw,Search,Trash2} from 'lucide-react';
import MotorIcon from './MotorIcon';
import ModelWorkspaceLayout from './ModelWorkspaceLayout';
import {loadDeviceLayout,saveDeviceLayout,resetDeviceLayout} from './device-layout';
import {request,write,type DeviceModel} from './api';
import {useNotifications} from './notifications';
import {deviceSurface,productFor} from './device-products';
import {captureRobotPreview,useRobotPreviewFrame} from './robot-preview-frame';
import DeviceModelViewport from './DeviceModelViewport';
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
 const [opening,setOpening]=useState<string|null>(null),[prepared,setPrepared]=useState<string[]>([]),[retained,setRetained]=useState<{name:string;left:number;top:number;width:number;height:number}|null>(null);
 const current=useRef(props);current.current=props;
 const mounted=useRef(true),pending=useRef<(()=>void)|null>(null),editor=useRef<DeviceEditorHandle>(null),stage=useRef<HTMLDivElement>(null),openingRef=useRef(opening);openingRef.current=opening;
 const entries=document?.models||props.models.map(({read_only,...definition})=>({definition,revision:'',read_only:read_only??true}));
 const sources=[...entries.map(e=>e.definition),...schemas.map(s=>s.example).filter(e=>!entries.some(v=>v.definition.name===e.name))];
 const entriesRef=useRef(entries);entriesRef.current=entries;
 const update=useCallback((entries:DeviceModelEntry[])=>{if(!mounted.current)return;setDocument({models:entries});current.current.onModelsChanged(entries.map(e=>({...e.definition,read_only:e.read_only})));},[]);
 const reload=useCallback(async()=>{const value=await request<Document>('device-models');if(!Array.isArray(value.models))throw Error('设备型号响应无效');update(value.models);setLoadError('');window.dispatchEvent(new Event('arena-device-details-refresh'));return value;},[update]);
 useEffect(()=>{mounted.current=true;void reload().catch(e=>{if(mounted.current)setLoadError(String(e));});void request<{protocols:ProtocolSchema[]}>('device-protocols').then(value=>{if(!Array.isArray(value.protocols))throw Error('协议定义响应无效');if(mounted.current)setSchemas(value.protocols);}).catch(e=>{if(mounted.current)notify('协议加载失败：'+String(e),'error');});return()=>{mounted.current=false;};},[reload,notify]);
 const report=(e:unknown)=>notify(String(e),'error');
 const refresh=useCallback(()=>{if(!schemas.length)void request<{protocols:ProtocolSchema[]}>('device-protocols').then(value=>{if(!Array.isArray(value.protocols))throw Error('协议响应无效');if(mounted.current)setSchemas(value.protocols);}).catch(e=>notify('协议加载失败：'+String(e),'error'));if(editor.current?.dirty||editor.current?.saving){notify('本地修改尚未同步，草稿已保留','info');return;}void reload().catch(e=>notify('设备型号加载失败：'+String(e),'error'));},[reload,notify,schemas.length]);
 useEffect(()=>{window.addEventListener('arena-device-models-refresh',refresh);return()=>window.removeEventListener('arena-device-models-refresh',refresh);},[refresh]);
 useEffect(()=>{if(props.selected){openingRef.current=null;setOpening(null);}},[props.selected]);
 useEffect(()=>{const retain=(event:Event)=>{const detail=(event as CustomEvent<{id:string;active:boolean}>).detail;if(!detail.id.startsWith('device:'))return;const rect=stage.current?.getBoundingClientRect();setRetained(detail.active&&rect?{name:detail.id.slice(7),left:rect.left,top:rect.top,width:rect.width,height:rect.height}:null);};window.document.addEventListener('robot-motion-retain',retain);return()=>window.document.removeEventListener('robot-motion-retain',retain);},[]);
 const warmup=entries.find(e=>productFor(e.definition)&&!prepared.includes(e.definition.name));
 const id=props.selected||opening||retained?.name||warmup?.definition.name||null,entry=entries.find(e=>e.definition.name===id),product=entry?productFor(entry.definition):undefined;
 const ready=useCallback(()=>{
  if(!id)return;const canvas=stage.current?.querySelector<HTMLCanvasElement>('canvas[data-ready="true"]');if(canvas)captureRobotPreview(deviceSurface(id),canvas);
  setPrepared(keys=>keys.includes(id)?keys:[...keys,id]);
  if(openingRef.current===id&&!current.current.selected)current.current.onSelect(id);
 },[id]);
 const failed=useCallback((message:string)=>{if(id)setPrepared(keys=>keys.includes(id)?keys:[...keys,id]);if(openingRef.current===id){openingRef.current=null;setOpening(null);notify(message,'error');}},[id,notify]);
 useEffect(()=>{if(opening===id&&stage.current?.querySelector('canvas[data-ready="true"]')){const tick=requestAnimationFrame(ready);return()=>cancelAnimationFrame(tick);}},[opening,id,ready]);
 const open=(name:string)=>{const target=entries.find(e=>e.definition.name===name);if(target&&productFor(target.definition))setOpening(name);else props.onSelect(name);};
 const context=(event:React.MouseEvent,name:string|null)=>{event.preventDefault();event.stopPropagation();setMenu({left:event.clientX,top:event.clientY,name});};
 const target=entries.find(e=>e.definition.name===menu?.name),blockedEdit=!!editor.current?.dirty||!!editor.current?.saving;
 const create=async()=>{
  const original=source?sources.find(e=>e.name===source):newDefinition;if(!original)return;setBusy(true);
  try{const product=productFor(original),definition={...original,name,product_key:product?.key};const saved=await write<DeviceModelEntry>('device-models/'+encodeURIComponent(name),{revision:null,definition},'PUT');update([...entriesRef.current,saved]);setCreating(false);if(product)setOpening(saved.definition.name);else props.onSelect(saved.definition.name);}catch(e){report('创建型号失败：'+String(e));}finally{setBusy(false);}
 };
 const prepareDelete=async(value:DeviceModelEntry)=>{setBusy(true);try{const details=await request<ModelDetails>('device-models/'+encodeURIComponent(value.definition.name)+'/details');if(!Array.isArray(details.usage))throw Error('引用查询响应无效');setDeleting({entry:value,details});}catch(e){report('无法查询使用情况：'+String(e));}finally{setBusy(false);}};
 const remove=async()=>{if(!deleting)return;setBusy(true);try{await write('device-models/'+encodeURIComponent(deleting.entry.definition.name),{revision:deleting.entry.revision},'DELETE');update(entriesRef.current.filter(e=>e.definition.name!==deleting.entry.definition.name));setDeleting(null);if(props.selected===deleting.entry.definition.name)props.onSelect(null);}catch(e){report('删除型号失败：'+String(e));}finally{setBusy(false);}};
 const reloadEditor=async(discard:boolean)=>{setBusy(true);try{const value=await reload(),latest=value.models.find(e=>e.definition.name===props.selected);if(latest){if(discard)editor.current?.discard(latest);else editor.current?.retry(latest);}setDiscarding(false);}catch(e){report('重新加载失败：'+String(e));}finally{setBusy(false);}};
 const createFrom=(source='')=>{setSource(source);setName('');setNewDefinition(source?null:{name:'',protocol:'',command_mode:'torque',command_limit:NaN,reduction:NaN,torque_nm_at_limit:null,parameter_source:'',parameters:{}});setNewParameters('{}');setCreating(true);};
 const filtered=entries.filter(e=>(e.definition.name+' '+(productFor(e.definition)?.manufacturer||'')).toLowerCase().includes(query.toLowerCase())&&(sourceFilter==='all'||e.read_only===(sourceFilter==='builtin'))&&(protocolFilter==='all'||e.definition.protocol===protocolFilter));
 return <Box aria-label="设备型号库" sx={{flex:1,minHeight:0,display:'flex',flexDirection:'column'}} onContextMenu={event=>{if(!props.selected)context(event,null);}}>
  {!props.selected&&<Box className="page-content" sx={{overflow:'auto',flex:1}}>
   <Stack direction="row" spacing={1.5} sx={{mb:2,alignItems:'center',flexWrap:'wrap',gap:1}}>
    <TextField size="small" placeholder="搜索电机型号" aria-label="搜索电机型号" value={query} onChange={e=>setQuery(e.target.value)} slotProps={{input:{startAdornment:<Search size={18} style={{marginRight:8}}/>}}} sx={{minWidth:220,mr:'auto!important'}}/>
    <TextField select size="small" label="来源" value={sourceFilter} onChange={e=>setSourceFilter(e.target.value)} sx={{width:120}}><MenuItem value="all">全部</MenuItem><MenuItem value="builtin">内置</MenuItem><MenuItem value="custom">自定义</MenuItem></TextField>
    <TextField select size="small" label="协议筛选" value={protocolFilter} onChange={e=>setProtocolFilter(e.target.value)} sx={{width:175}}><MenuItem value="all">全部协议</MenuItem>{schemas.map(s=><MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}</TextField>
    <Tooltip title="刷新"><IconButton aria-label="刷新设备型号" onClick={refresh}><RefreshCw size={20}/></IconButton></Tooltip>
   </Stack>
   {loadError&&<Typography color="error">{loadError}</Typography>}
   <Box className="card-grid" sx={{gridTemplateColumns:'repeat(auto-fill,minmax(min(100%,320px),1fr))'}}>{filtered.map(e=><DeviceCard key={e.definition.name} entry={e} opening={opening===e.definition.name} onOpen={()=>open(e.definition.name)} onContextMenu={event=>context(event,e.definition.name)}/>)}</Box>
   {!filtered.length&&document&&<Typography color="text.secondary" sx={{p:4,textAlign:'center'}}>没有符合条件的型号</Typography>}
  </Box>}
  <Box ref={stage} aria-hidden={!props.selected||undefined} data-robot-preparing={!props.selected&&!!opening?true:undefined} data-robot-surface={props.selected?deviceSurface(props.selected):undefined} sx={props.selected?{display:'flex',flexDirection:'column',flex:1,minHeight:0}:{display:'flex',flexDirection:'column',position:'fixed',top:0,left:80,right:0,height:'100dvh',visibility:'hidden',pointerEvents:'none',...(retained?{left:retained.left,top:retained.top,width:retained.width,height:retained.height,right:'auto'}:{})}}>
   <Box sx={{height:64,flexShrink:0,display:'flex',alignItems:'center',gap:1,px:1.5,borderBottom:'1px solid',borderColor:'divider',bgcolor:'background.paper'}}>
    <Tooltip title="返回设备"><IconButton aria-label="返回设备" onClick={()=>props.onSelect(null)}><ArrowLeft size={22}/></IconButton></Tooltip>
    <Tooltip title="型号菜单"><IconButton aria-label="型号菜单" onClick={event=>context(event,id)}><MenuIcon size={21}/></IconButton></Tooltip>
    <Typography data-robot-caption variant="subtitle1" sx={{ml:1,fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',flexShrink:1}}>{id}</Typography>
    <Stack direction="row" role="tablist" aria-label="型号详情" sx={{ml:'auto',gap:1,pl:2,minWidth:0,overflowX:'auto',flexShrink:0}}>{['参数','使用情况','修订记录','资料'].map((label,index)=><Button key={label} role="tab" aria-selected={detailTab===index} variant={detailTab===index?'contained':'text'} disableElevation onClick={()=>setDetailTab(index)} sx={{minWidth:72,whiteSpace:'nowrap'}}>{label}</Button>)}</Stack>
   </Box>
   <ModelWorkspaceLayout model={layout} onModelChange={saveDeviceLayout} label="电机可停靠工作区" panels={{
    model:<Box onContextMenu={event=>{event.preventDefault();event.stopPropagation();}} sx={{height:'100%',minWidth:0}}>{product?<DeviceModelViewport key={id+':'+product.model} url={product.model} onReady={ready} onError={failed}/>:<Box sx={{display:'grid',placeContent:'center',height:'100%',textAlign:'center',gap:2,color:'text.secondary'}}><Box sx={{mx:'auto'}}><MotorIcon size={48}/></Box><Typography>尚未关联已核实的三维模型</Typography></Box>}</Box>,
    properties:<Box sx={{height:'100%',minHeight:0,overflow:'hidden'}}>{props.selected&&document&&entry&&<DeviceModelDetails tab={detailTab} key={entry.definition.name} ref={editor} entry={entry} schemas={schemas} onSaved={saved=>update(entriesRef.current.map(e=>e.definition.name===saved.definition.name?saved:e))}/>}</Box>
   }}/>

  </Box>
  <Menu open={!!menu} onClose={()=>setMenu(null)} disableRestoreFocus anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined} slotProps={{transition:{onExited:()=>{pending.current?.();pending.current=null;}}}}>
   {props.selected&&<MenuItem onClick={()=>{setMenu(null);setLayout(resetDeviceLayout());}}><ListItemIcon><LayoutTemplate size={18}/></ListItemIcon>恢复默认布局</MenuItem>}
   <MenuItem disabled={!document||!schemas.length||busy||blockedEdit} onClick={()=>{pending.current=()=>createFrom();setMenu(null);}}><ListItemIcon><Plus size={18}/></ListItemIcon>新建型号</MenuItem>
   <MenuItem disabled={!target||busy||blockedEdit||!document} onClick={()=>{pending.current=()=>createFrom(target!.definition.name);setMenu(null);}}><ListItemIcon><Copy size={18}/></ListItemIcon>复制为新型号</MenuItem>
   <MenuItem disabled={!props.selected||busy||!!editor.current?.saving} onClick={()=>{setMenu(null);if(editor.current?.dirty||editor.current?.blocked){pending.current=()=>setDiscarding(true);}else void reloadEditor(true);}}><ListItemIcon><RefreshCw size={18}/></ListItemIcon>重新加载型号</MenuItem>
   {editor.current?.blocked&&<MenuItem disabled={busy} onClick={()=>{setMenu(null);void reloadEditor(false);}}><ListItemIcon><RotateCcw size={18}/></ListItemIcon>以当前草稿重试</MenuItem>}
   <MenuItem disabled={!document||!target||busy||blockedEdit} onClick={()=>{pending.current=()=>void prepareDelete(target!);setMenu(null);}}><ListItemIcon><Trash2 size={18}/></ListItemIcon>删除型号</MenuItem>
   <MenuItem disabled={!document||busy||blockedEdit} onClick={()=>{setMenu(null);setBusy(true);void request<Document>('device-models/restore-builtins','POST').then(value=>update(value.models)).catch(e=>report('恢复失败：'+String(e))).finally(()=>setBusy(false));}}><ListItemIcon><RotateCcw size={18}/></ListItemIcon>恢复内置型号</MenuItem>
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
   {frame?<Box component="img" src={frame.image} alt={entry.definition.name+' 三维渲染'} draggable={false} sx={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'contain',pointerEvents:'none'}}/>:product?<Skeleton variant="rectangular" height="100%"/>:<Box sx={{display:'grid',placeContent:'center',height:'70%',color:'text.secondary'}}><MotorIcon size={56}/></Box>}
   <Box sx={{position:'absolute',inset:0,background:'linear-gradient(180deg,transparent 64%,rgba(255,251,255,.65) 80%,#fffbff 100%)',pointerEvents:'none'}}/>
   <Box data-robot-caption sx={{position:'absolute',bottom:25,left:16,right:16,textAlign:'center'}}><Typography variant="h5" sx={{fontWeight:700}}>{entry.definition.name}</Typography><Typography variant="caption" color="text.secondary">{product?.manufacturer||'产品型号待确认'} · {entry.read_only?'内置':'自定义'}</Typography></Box>
  </Box>
 </CardActionArea>{opening&&<LinearProgress aria-label={'正在加载 '+entry.definition.name} sx={{position:'absolute',top:0,left:0,right:0,height:3}}/>}</Card>;
}

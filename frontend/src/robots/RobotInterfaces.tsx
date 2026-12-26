import {menuPosition} from '../ui/menu-trigger';
import {PropertyTextField as TextField,InspectorContext} from '../ui/InspectorContext';
import PropertySection from '../ui/PropertySection';
import {useEffect,useRef,useState} from 'react';
import {Box,Button,Checkbox,Chip,Dialog,DialogActions,DialogContent,DialogTitle,FormControlLabel,Menu,MenuItem,ListItemIcon,Stack,Tab,Tabs,Tooltip,Typography} from '@mui/material';
import {Cable,Network,Plus,Trash2,Pencil,ArrowUpRight} from 'lucide-react';
import ModuleTree from './ModuleTree';
import {useNotifications} from '../ui/notifications';
import {interfaceConfiguration,interfaceComponents,interfaceUsers,renameInterface} from './robot-interfaces';
import type {CanInterface,SerialInterface,NetworkEndpoint,Definition,InterfaceConfiguration,RobotVariantSpec} from '../api';
const readOnlyReason='基础 PROTO 为只读，请添加或复制 PROTO 后编辑';
function Hint({title,children}:{title:string;children:React.ReactNode}){return title?<Tooltip title={title} arrow><Box component="span" sx={{display:'block','& > .MuiFormControl-root':{width:'100%'}}}>{children}</Box></Tooltip>:<>{children}</>;}
type Kind='can'|'serial'|'network';
type Endpoint=CanInterface|SerialInterface|NetworkEndpoint;
const kinds={can:{label:'CAN',Icon:Cable,prefix:'can'},serial:{label:'串口',Icon:Cable,prefix:'serial'},network:{label:'网络',Icon:Network,prefix:'network'}};
function fields(kind:Kind,endpoint:Endpoint,change:(endpoint:Endpoint)=>void,disabled=false){
 const hint=(node:React.ReactNode)=>disabled?<Hint title={readOnlyReason}>{node}</Hint>:node;
 const input=(label:string,value:number,property:string,min:number,max:number)=><TextField label={label} type="number" value={value} disabled={disabled} onChange={e=>change({...endpoint,[property]:Number(e.target.value)})} slotProps={{htmlInput:{min,max}}}/>;
 if(kind==='can')return hint(input('标称速率（bit/s）',(endpoint as CanInterface).bitrate,'bitrate',1000,10000000));
 if(kind==='serial'){const port=endpoint as SerialInterface;return hint(<>
  {input('波特率',port.baud_rate,'baud_rate',300,4000000)}
  <Box data-interface-fields sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:1.5,gridColumn:'1 / -1'}}>
   <TextField select label="数据位" value={port.data_bits} disabled={disabled} onChange={e=>change({...port,data_bits:Number(e.target.value)})}>{[5,6,7,8].map(v=><MenuItem key={v} value={v}>{v}</MenuItem>)}</TextField>
   <TextField select label="停止位" value={port.stop_bits} disabled={disabled} onChange={e=>change({...port,stop_bits:Number(e.target.value)})}>{[1,2].map(v=><MenuItem key={v} value={v}>{v}</MenuItem>)}</TextField>
   <TextField select label="校验" value={port.parity} disabled={disabled} onChange={e=>change({...port,parity:e.target.value as SerialInterface['parity']})}>{[['none','无'],['even','偶'],['odd','奇']].map(([v,label])=><MenuItem key={v} value={v}>{label}</MenuItem>)}</TextField>
  </Box>
 </>);}
 const port=endpoint as NetworkEndpoint;return hint(<>
  <TextField select label="地址" value={port.address} disabled={disabled} onChange={e=>change({...port,address:e.target.value as NetworkEndpoint['address']})}>{['127.0.0.1','::1'].map(v=><MenuItem key={v} value={v}>{v}</MenuItem>)}</TextField>
  <Box data-interface-fields sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:1.5,gridColumn:'1 / -1'}}>
   <TextField select label="协议" value={port.protocol} disabled={disabled} onChange={e=>change({...port,protocol:e.target.value as NetworkEndpoint['protocol']})}>{['tcp','udp'].map(v=><MenuItem key={v} value={v}>{v.toUpperCase()}</MenuItem>)}</TextField>
   {input('端口',port.port,'port',1,65535)}
  </Box>

 </>);
}
const validName=(name:string,kind:Kind)=>/^[a-zA-Z0-9_]+$/.test(name)&&name.length<=(kind==='can'?15:32)&&(kind!=='can'||name!=='lo');
function validEndpoint(kind:Kind,endpoint:Endpoint){if(!validName(endpoint.name,kind))return false;if(kind==='can')return Number.isInteger((endpoint as CanInterface).bitrate)&&(endpoint as CanInterface).bitrate>=1000&&(endpoint as CanInterface).bitrate<=10000000;if(kind==='serial')return Number.isInteger((endpoint as SerialInterface).baud_rate)&&(endpoint as SerialInterface).baud_rate>=300&&(endpoint as SerialInterface).baud_rate<=4000000;return Number.isInteger((endpoint as NetworkEndpoint).port)&&(endpoint as NetworkEndpoint).port>=1&&(endpoint as NetworkEndpoint).port<=65535;}
function CreateInterface({config,onClose,onCreate}:{config:InterfaceConfiguration;onClose:()=>void;onCreate:(kind:Kind,endpoint:Endpoint)=>void}){
 const names=[...config.can,...config.serial,...config.network].map(i=>i.name);
 const unique=(prefix:string)=>{let i=0;while(names.includes(prefix+i))i++;return prefix+i;};
 const [kind,setKind]=useState<Kind>('can');
 const [drafts,setDrafts]=useState<Record<Kind,Endpoint>>(()=>({can:{name:unique('can'),bitrate:1000000},serial:{name:unique('tty'),baud_rate:115200,data_bits:8,stop_bits:1,parity:'none'},network:{name:unique('network'),protocol:'udp',address:'127.0.0.1',port:9000}}));
 const endpoint=drafts[kind],duplicate=names.includes(endpoint.name),valid=validEndpoint(kind,endpoint)&&!duplicate;
 return <Dialog open onClose={onClose} maxWidth={false} slotProps={{paper:{sx:{width:680,height:460,maxWidth:'calc(100vw - 48px)',maxHeight:'calc(100dvh - 48px)',borderRadius:'12px','& .MuiOutlinedInput-root':{borderRadius:'8px'},'& .MuiButton-root':{borderRadius:'8px'}}}}}>
  <DialogTitle>添加接口</DialogTitle>
  <Tabs value={kind} onChange={(_,value)=>setKind(value)} variant="fullWidth" aria-label="接口类型" sx={{px:2,borderBottom:1,borderColor:'divider','& .MuiTab-root':{minHeight:64,textTransform:'none',fontWeight:600,gap:1},'& .Mui-selected':{bgcolor:'action.selected'}}}>
   {Object.entries(kinds).map(([id,{label,Icon}])=><Tab key={id} value={id} icon={<Icon size={22}/>} iconPosition="start" label={label}/>)}
  </Tabs>
  <DialogContent dividers sx={{flex:1,overflowY:'auto'}}><Box sx={{pt:1,display:"grid",gridTemplateColumns:{xs:"1fr",sm:"1fr 1fr"},gap:2,alignItems:"start"}}>
   <TextField autoFocus label="接口名称" value={endpoint.name} error={!!endpoint.name&&(!validName(endpoint.name,kind)||duplicate)} onChange={e=>setDrafts({...drafts,[kind]:{...endpoint,name:e.target.value}})}/>
   {fields(kind,endpoint,next=>setDrafts({...drafts,[kind]:next}))}
  </Box></DialogContent>
  <DialogActions sx={{px:3,py:1.5}}><Button onClick={onClose}>取消</Button><Button variant="contained" disabled={!valid} onClick={()=>onCreate(kind,endpoint)}>创建</Button></DialogActions>
 </Dialog>;
}
export function useRobotInterfaces({definition,spec,patch,readOnly,selected,onSelect,onVisit}:{definition:Definition;spec:RobotVariantSpec|null;patch:(value:Partial<RobotVariantSpec>)=>void;readOnly:boolean;selected:string|null;onSelect:(id:string|null)=>void;onVisit:(id:string)=>void}){
 const notify=useNotifications(),config=interfaceConfiguration(definition,spec);
 const [creating,setCreating]=useState(false),[menu,setMenu]=useState<{left:number;top:number;id:string|null}|null>(null);
 const pending=useRef<(()=>void)|null>(null);
 const kind=(selected?.split(':')[0]||'') as Kind,name=selected?.slice(selected.indexOf(':')+1)||'';
 const endpoint=kind in kinds?(config[kind] as Endpoint[]).find(i=>i.name===name):undefined;
 const [draftName,setDraftName]=useState(name),nameRef=useRef<HTMLInputElement>(null);
 useEffect(()=>setDraftName(name),[name]);
 const commit=(next:InterfaceConfiguration)=>patch({interfaces:next});
 const replace=(kind:Kind,old:string,next:Endpoint)=>commit({...config,[kind]:(config[kind] as Endpoint[]).map(i=>i.name===old?next:i)});
 const context=(event:React.MouseEvent,id:string|null)=>{event.preventDefault();event.stopPropagation();if(id)onSelect(id);setMenu({...menuPosition(event),id});};
 const targetName=menu?.id?.slice(menu.id.indexOf(':')+1),users=targetName?interfaceUsers(targetName,definition,spec):[];
 const remove=()=>{if(!menu?.id||!targetName)return;const type=menu.id.split(':')[0] as Kind;commit({...config,[type]:config[type].filter(i=>i.name!==targetName)});if(selected===menu.id)onSelect(null);setMenu(null);};
 const rename=()=>{
  if(!endpoint||draftName===name)return;
  if(!validName(draftName,kind)||[...config.can,...config.serial,...config.network].some(i=>i.name===draftName)){notify('接口名称无效或已被使用','error');return;}
  commit(renameInterface(config,name,draftName,definition,spec));onSelect(kind+':'+draftName);
 };
 const list=<Box className="dock-content" aria-label="机器人接口" onContextMenu={e=>context(e,null)} sx={{minHeight:'100%'}}>
  {!readOnly && <Button size="small" startIcon={<Plus size={16}/>} sx={{px:1,borderRadius:'8px'}} onClick={()=>setCreating(true)}>添加接口</Button>}
  <ModuleTree selected={selected} onSelect={onSelect} onContextMenu={context} groups={Object.entries(kinds).map(([id,{label,Icon}])=>({id:'interfaces:'+id,label,items:(config[id as Kind] as Endpoint[]).map(i=>({id:id+':'+i.name,label:i.name,ariaLabel:label+' '+i.name,icon:<Icon size={16}/>}))}))}/>
  <Menu open={!!menu} onClose={()=>setMenu(null)} disableRestoreFocus anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined} slotProps={{transition:{onExited:()=>{pending.current?.();pending.current=null;}}}}>
   {!menu?.id && <Hint title={readOnly?readOnlyReason:''}><MenuItem disabled={readOnly}
     onClick={()=>{pending.current=()=>setCreating(true);setMenu(null);}}>
     <ListItemIcon><Plus size={18}/></ListItemIcon>添加接口
   </MenuItem></Hint>}
   {menu?.id && <Hint title={readOnly?readOnlyReason:''}><MenuItem disabled={readOnly}
     onClick={()=>{pending.current=()=>{nameRef.current?.focus();nameRef.current?.select();};setMenu(null);}}>
     <ListItemIcon><Pencil size={18}/></ListItemIcon>重命名
   </MenuItem></Hint>}
   {menu?.id && <Hint title={readOnly?readOnlyReason:users.length?'接口正在被使用：'+users.join('、')+'。请先迁移组件并解除程序绑定':''}>
    <MenuItem disabled={readOnly||users.length>0} onClick={remove} sx={{color:'error.main'}}>
     <ListItemIcon sx={{color:'inherit'}}><Trash2 size={18}/></ListItemIcon>删除接口
    </MenuItem>
   </Hint>}
  </Menu>
  {creating&&<CreateInterface config={config} onClose={()=>setCreating(false)} onCreate={(kind,endpoint)=>{commit({...config,[kind]:[...config[kind],endpoint]});onSelect(kind+':'+endpoint.name);setCreating(false);}}/>}
 </Box>;
 const components=interfaceComponents(definition,spec);
 const bound=components.filter(c=>c.connection?.interface===name);
 const properties=<InspectorContext.Provider value={true}>{endpoint?<Stack spacing={3} className="dock-content robot-properties" component="section" aria-label="接口配置">
  <Stack direction="row" sx={{alignItems:"center",justifyContent:"space-between"}}><Typography component="h3" variant="subtitle1" sx={{fontWeight:600}}>{name}</Typography><Chip size="small" label={{can:'虚拟 CAN',serial:'PTY 串口',network:'隔离网络'}[kind]}/></Stack>
  <PropertySection title="接口参数"><Hint title={readOnly?readOnlyReason:'名称使用字母、数字或下划线；失焦后同步更新引用'}><TextField inputRef={nameRef} label="接口名称" value={draftName} disabled={readOnly} error={!!draftName&&(!validName(draftName,kind)||draftName!==name&&[...config.can,...config.serial,...config.network].some(i=>i.name===draftName))} onChange={e=>setDraftName(e.target.value)} onBlur={rename} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.querySelector('input')?.blur();if(e.key==='Escape')setDraftName(name);}}/></Hint>
  {fields(kind,endpoint,next=>replace(kind,name,next),readOnly)}
  </PropertySection><PropertySection title="组件绑定">
  {components.filter(c=>c.kind===kind).map(c=><Box key={c.key} sx={{display:'flex',alignItems:'center',gap:1,flexWrap:'wrap'}}>
   <Hint title={readOnly?readOnlyReason:c.connection?.interface===name&&c.kind!=='network'?'组件必须保留接口绑定；请在另一个同类接口中勾选该组件以迁移':''}><FormControlLabel sx={{flex:1,minWidth:100,m:0}} control={<Checkbox size="small" disabled={readOnly||c.connection?.interface===name&&c.kind!=='network'} checked={c.connection?.interface===name} onChange={e=>{const next={...config.components};if(e.target.checked)next[c.key]={interface:name,...(kind==='can'?{address:c.connection?.address||1}:{})};else delete next[c.key];commit({...config,components:next});}}/>} label={c.name}/></Hint>
   {kind==='can'&&c.connection?.interface===name&&<Hint title={readOnly?readOnlyReason:'设备地址必须唯一，范围 1–255'}><TextField size="small" type="number" label="设备地址" sx={{width:100}} value={c.connection.address??1} disabled={readOnly} onChange={e=>commit({...config,components:{...config.components,[c.key]:{interface:name,address:Number(e.target.value)}}})} slotProps={{htmlInput:{min:1,max:255}}}/></Hint>}
   <Button aria-label={'查看组件 '+c.name} size="small" onClick={()=>onVisit(c.id)} sx={{minWidth:32}}><ArrowUpRight size={16}/></Button>
  </Box>)}
  {!components.some(c=>c.kind===kind)&&<Typography variant="body2" color="text.secondary">无可绑定组件</Typography>}
  </PropertySection><PropertySection title="程序绑定">
  {definition.programs.map(p=><Hint key={p.id} title={readOnly?readOnlyReason:''}><FormControlLabel sx={{m:0}} label={p.id} control={<Checkbox size="small" disabled={readOnly} checked={(config.programs[p.id]||p.interfaces||[]).includes(name)} onChange={e=>{const refs=config.programs[p.id]||p.interfaces||[];commit({...config,programs:{...config.programs,[p.id]:e.target.checked?[...refs,name]:refs.filter(i=>i!==name)}});}}/>}/></Hint>)}
  {!definition.programs.length&&<Typography variant="body2" color="text.secondary">未声明程序</Typography>}
  </PropertySection>
  {!!bound.length&&<Typography variant="body2" color="text.secondary">已被 {bound.length} 个组件引用</Typography>}
 </Stack>:<Box className="dock-content robot-properties"><Typography color="text.secondary">选择接口</Typography></Box>}</InspectorContext.Provider>;
 return {list,properties};
}

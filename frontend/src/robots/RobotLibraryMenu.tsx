import RobotAssembly from './RobotAssembly';
import {robotKey} from './robot-definition';
import {useRef,useState,type MouseEvent} from 'react';
import {Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,ListItemIcon,Menu,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {Copy,Plus,Trash2} from 'lucide-react';
import type * as Effect from 'effect/Effect';
import {exchange, type WorkspaceTransport} from '../core/http';
import {useTaskSlot} from '../ui/useTaskSlot';
import {workspaceTask,type Definition} from '../api';
import {useNotifications} from '../ui/notifications';

interface Usage {revision:string;loaded:boolean;scenes:{project:string;scene:string;instance:string}[]}
export default function RobotLibraryMenu({robots,busy,onRefresh,onAssembly,children}:{robots:Definition[];busy:boolean;onRefresh:()=>void;onAssembly?:(id:string)=>void;children:(context:(e:MouseEvent,key:string|null)=>void,newRobot:()=>void)=>React.ReactNode}){
 const notify=useNotifications(),pending=useRef<(()=>void)|null>(null);
 const [menu,setMenu]=useState<{left:number;top:number;key:string|null}|null>(null),[creating,setCreating]=useState(false),[working,setWorking]=useState(false);
 const [source,setSource]=useState(''),[name,setName]=useState(''),[version,setVersion]=useState('1.0.0');
 const [deleting,setDeleting]=useState<{key:string;usage:Usage}|null>(null);
 const context=(e:MouseEvent,key:string|null)=>{e.preventDefault();e.stopPropagation();setMenu({left:e.clientX,top:e.clientY,key});};
 const begin=(key?:string)=>{setSource(key||'');setName('');setVersion('1.0.0');setCreating(true);};
 const operation = useTaskSlot();
 function submit<A>(task: Effect.Effect<A,Error,WorkspaceTransport>, label:string, success:(value:A) => void) {
  if (operation.busy) return;
  setWorking(true);
  return operation.start(workspaceTask(task), {
   success, failure: error => notify(label + '：' + error, 'error'), settled: () => setWorking(false),
  });
 }
 const create = () => {
  const body = {name, version, ...(source ? {source} : {})};
  return submit(exchange('robots', 'POST', {body}), '创建失败', () => {
   setCreating(false);
   onRefresh();
   notify('机器人已创建', 'success');
  });
 };
 const prepareDelete = (key:string) => submit(exchange<Usage>('robots/' + encodeURIComponent(key) + '/usage'),
  '无法查询引用', usage => setDeleting({key, usage}));
 const remove = () => {
  if (!deleting) return;
  const body = {revision:deleting.usage.revision};
  return submit(exchange('robots/' + encodeURIComponent(deleting.key), 'DELETE', {body}), '删除失败', () => {
   setDeleting(null);
   onRefresh();
   notify('机器人已删除', 'success');
  });
 };
 const disabled=busy||working;
 const paper={width:560,height:360,maxWidth:'calc(100vw - 48px)',borderRadius:'12px','& .MuiOutlinedInput-root':{borderRadius:'8px'}};
 return <>{children(context,()=>begin())}
 <Menu open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined} slotProps={{transition:{onExited:()=>{const action=pending.current;pending.current=null;action?.();}}}}>
  <MenuItem disabled={disabled} onClick={()=>{pending.current=()=>begin();setMenu(null);}}><ListItemIcon><Plus size={18}/></ListItemIcon>新建机器人</MenuItem>
  <MenuItem disabled={disabled||!menu?.key} onClick={()=>{const key=menu!.key!;pending.current=()=>begin(key);setMenu(null);}}><ListItemIcon><Copy size={18}/></ListItemIcon>复制为新机器人</MenuItem>
  <MenuItem disabled={disabled||!menu?.key} onClick={()=>{const key=menu!.key!;pending.current=()=>void prepareDelete(key);setMenu(null);}}><ListItemIcon><Trash2 size={18}/></ListItemIcon>删除机器人</MenuItem>
 </Menu>
 {creating&&!source&&<RobotAssembly robots={robots} busy={busy} onClose={()=>setCreating(false)} onCreated={(id,assembly)=>{
   setCreating(false);if(assembly)onAssembly?.(id);onRefresh();notify('机器人已创建','success');
 }}/>}
 <Dialog open={creating&&!!source} onClose={()=>{if(!working)setCreating(false);}} maxWidth={false} slotProps={{paper:{sx:paper}}}><DialogTitle>{source?'复制为新机器人':'新建机器人'}</DialogTitle><DialogContent dividers><Stack spacing={2} sx={{pt:1}}>
  <TextField autoFocus label="机器人名称" value={name} disabled={working} onChange={e=>setName(e.target.value)} error={!!name&&!/^[a-zA-Z0-9_-]{1,48}$/.test(name)}/>
  <TextField label="版本" value={version} disabled={working} onChange={e=>setVersion(e.target.value)}/>
  {source&&<TextField select label="基于机器人" value={source} disabled={working} onChange={e=>setSource(e.target.value)}>{robots.map(r=><MenuItem key={robotKey(r)} value={robotKey(r)}>{r.definition_id} · {r.version}</MenuItem>)}</TextField>}
  {source&&<Typography variant="body2" color="text.secondary">复制全部 PROTO、组件、接口和程序配置，共用模型资源。</Typography>}
 </Stack></DialogContent><DialogActions><Button disabled={working} onClick={()=>setCreating(false)}>取消</Button><Button variant="contained" disabled={disabled||!/^[a-zA-Z0-9_-]{1,48}$/.test(name)||!/^[a-zA-Z0-9_.-]{1,16}$/.test(version)||robots.some(r=>robotKey(r)===name+':'+version)} onClick={()=>void create()}>创建</Button></DialogActions></Dialog>
 <Dialog open={!!deleting} onClose={()=>{if(!working)setDeleting(null);}} fullWidth maxWidth="sm" slotProps={{paper:{sx:{borderRadius:'12px'}}}}><DialogTitle>删除机器人</DialogTitle><DialogContent dividers><Typography>删除 {deleting?.key}？</Typography>
  {deleting?.usage.loaded&&<Typography color="error" sx={{mt:2}}>当前运行工作区已加载此机器人，请先加载其他场景。</Typography>}
  {!!deleting?.usage.scenes.length&&<Box sx={{mt:2}}><Typography color="error">请先从以下场景移除此机器人：</Typography>{deleting.usage.scenes.map(s=><Typography key={s.project+':'+s.scene+':'+s.instance}>{s.project} · {s.scene} · {s.instance}</Typography>)}</Box>}
 </DialogContent><DialogActions><Button disabled={working} onClick={()=>setDeleting(null)}>取消</Button><Button color="error" disabled={disabled||!!deleting?.usage.loaded||!!deleting?.usage.scenes.length} onClick={()=>void remove()}>删除</Button></DialogActions></Dialog>
 </>;
}

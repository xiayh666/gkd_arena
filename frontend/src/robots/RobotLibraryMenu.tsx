import {menuPosition} from '../ui/menu-trigger';
import RobotAssembly from './RobotAssembly';
import {robotKey} from './robot-definition';
import {useRef,useState,type MouseEvent} from 'react';
import {Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,ListItemIcon,Menu,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {Copy,Plus,Trash2} from 'lucide-react';
import type * as Effect from 'effect/Effect';
import type {CatalogUpdates} from '../application/catalog';
import type {WorkspaceTransport} from '../core/http';
import {useCommand} from '../ui/useCommand';
import {type Definition} from '../api';
import {useNotifications} from '../ui/notifications';

import {addRobot, canRemove, confirmRemoval, inspectRemoval, robotIdentity, type Removal} from './assembly';
export default function RobotLibraryMenu({robots,busy,onAssembly,children}:{robots:Definition[];busy:boolean;onAssembly?:(id:string)=>void;children:(context:(e:MouseEvent,key:string|null)=>void,newRobot:()=>void)=>React.ReactNode}){
 const notify=useNotifications(),pending=useRef<(()=>void)|null>(null);
 const [menu,setMenu]=useState<{left:number;top:number;key:string|null}|null>(null),[creating,setCreating]=useState(false);
 const [source,setSource]=useState(''),[name,setName]=useState(''),[version,setVersion]=useState('1.0.0');
 const [deleting,setDeleting]=useState<Removal|null>(null);
 const context=(e:MouseEvent,key:string|null)=>{e.preventDefault();e.stopPropagation();setMenu({...menuPosition(e),key});};
 const begin=(key?:string)=>{setSource(key||'');setName('');setVersion('1.0.0');setCreating(true);};
 const {busy:working, submit:runCommand} = useCommand();
 function submit<A>(task: Effect.Effect<A,Error,WorkspaceTransport|CatalogUpdates>, label:string, success:(value:A) => void) {
  return runCommand(task, {
   success, failure: error => notify(label + '：' + error, 'error'),
  });
 }
 const identity = robotIdentity(robots, name, version);
 const create = () => {
  return submit(addRobot(robots, name, version, {kind:'copy', source}), '创建失败', () => {
   setCreating(false);
   notify('机器人已创建', 'success');
  });
 };
 const prepareDelete = (key:string) => submit(inspectRemoval(key), '无法查询引用', setDeleting);
 const remove = () => {
  if (!deleting) return;
  return submit(confirmRemoval(robots, deleting), '删除失败', () => {
   setDeleting(null);
   notify('机器人已删除', 'success');
  });
 };
 const disabled=busy||working;
 const paper={width:560,height:360,maxWidth:'calc(100vw - 48px)',borderRadius:'12px','& .MuiOutlinedInput-root':{borderRadius:'8px'}};
 return <>{children(context,()=>{if(!disabled)begin();})}
 <Menu open={!!menu} onClose={()=>setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu?{left:menu.left,top:menu.top}:undefined} slotProps={{transition:{onExited:()=>{const action=pending.current;pending.current=null;action?.();}}}}>
  {!menu?.key && <MenuItem disabled={disabled} onClick={()=>{pending.current=()=>begin();setMenu(null);}}>
    <ListItemIcon><Plus size={17}/></ListItemIcon>新建机器人
  </MenuItem>}
  {menu?.key && <MenuItem disabled={disabled} onClick={()=>{
    const key=menu.key!;pending.current=()=>begin(key);setMenu(null);
  }}><ListItemIcon><Copy size={17}/></ListItemIcon>复制为新机器人</MenuItem>}
  {menu?.key && <MenuItem disabled={disabled} sx={{color:'error.main'}} onClick={()=>{
    const key=menu.key!;pending.current=()=>void prepareDelete(key);setMenu(null);
  }}><ListItemIcon><Trash2 size={17}/></ListItemIcon>删除机器人</MenuItem>}
 </Menu>
 {creating&&!source&&<RobotAssembly robots={robots} busy={disabled} onClose={()=>setCreating(false)} onCreated={(id,assembly)=>{
   setCreating(false);if(assembly)onAssembly?.(id);notify('机器人已创建','success');
 }}/>}
 <Dialog open={creating&&!!source} onClose={()=>{if(!working)setCreating(false);}} maxWidth={false} slotProps={{paper:{sx:paper}}}><DialogTitle>{source?'复制为新机器人':'新建机器人'}</DialogTitle><DialogContent dividers><Stack spacing={2} sx={{pt:1}}>
  <TextField autoFocus label="机器人名称" value={name} disabled={working} onChange={e=>setName(e.target.value)} error={!!name&&!identity.validName}/>
  <TextField label="版本" value={version} disabled={working} onChange={e=>setVersion(e.target.value)}/>
  {source&&<TextField select label="基于机器人" value={source} disabled={working} onChange={e=>setSource(e.target.value)}>{robots.map(r=><MenuItem key={robotKey(r)} value={robotKey(r)}>{r.definition_id} · {r.version}</MenuItem>)}</TextField>}
  {source&&<Typography variant="body2" color="text.secondary">复制全部 PROTO、组件、接口和程序配置，共用模型资源。</Typography>}
 </Stack></DialogContent><DialogActions><Button disabled={working} onClick={()=>setCreating(false)}>取消</Button><Button variant="contained" disabled={disabled||!identity.valid} onClick={()=>void create()}>创建</Button></DialogActions></Dialog>
 <Dialog open={!!deleting} onClose={()=>{if(!working)setDeleting(null);}} fullWidth maxWidth="sm" slotProps={{paper:{sx:{borderRadius:'12px'}}}}><DialogTitle>删除机器人</DialogTitle><DialogContent dividers><Typography>删除 {deleting?.key}？</Typography>
  {deleting?.usage.loaded&&<Typography color="error" sx={{mt:2}}>当前运行工作区已加载此机器人，请先加载其他场景。</Typography>}
  {!!deleting?.usage.scenes.length&&<Box sx={{mt:2}}><Typography color="error">请先从以下场景移除此机器人：</Typography>{deleting.usage.scenes.map(s=><Typography key={s.project+':'+s.scene+':'+s.instance}>{s.project} · {s.scene} · {s.instance}</Typography>)}</Box>}
 </DialogContent><DialogActions><Button disabled={working} onClick={()=>setDeleting(null)}>取消</Button><Button color="error" disabled={disabled||!deleting||!canRemove(deleting)} onClick={()=>void remove()}>删除</Button></DialogActions></Dialog>
 </>;
}

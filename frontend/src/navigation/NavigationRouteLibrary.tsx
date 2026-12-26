import {useEffect,useState} from 'react';
import {Box,Button,Dialog,DialogActions,DialogContent,DialogContentText,DialogTitle,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {useNotifications} from '../ui/notifications';
import type {NavigationResult} from './navigation-view';

type Point=[number,number];
type Entry={id:string;name:string;points:Point[];generation:number[]|null;sourceEpoch:number|null;resets:number|null};
const validPoints=(v:unknown):v is Point[]=>Array.isArray(v)&&v.length>=2&&v.length<=256&&v.every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<1e6));
function read(key:string):Entry[]{
 try{const v=JSON.parse(localStorage.getItem(key)||'[]');if(!Array.isArray(v))return [];return v.filter((r:Entry)=>r&&typeof r.id==='string'&&typeof r.name==='string'&&r.name.trim()&&validPoints(r.points));}catch{return [];}
}
export default function NavigationRouteLibrary({storageKey,robot,value,route,setRoute}:{storageKey:string;robot:string;value:NavigationResult|null;route:Point[];setRoute:(points:Point[])=>void}){
 const notify=useNotifications(),key='arena.navigation.routes.'+storageKey+':'+robot;
 const [entries,setEntries]=useState<Entry[]>(()=>read(key)),[selected,setSelected]=useState(''),[name,setName]=useState(''),[remove,setRemove]=useState(false);
 useEffect(()=>{setEntries(read(key));setSelected('');setName('');},[key]);
 const chosen=entries.find(e=>e.id===selected),snapshot=value?.available?value.snapshot:null;
 const sameSession=!!chosen&&!!snapshot&&snapshot.state==='tracking'&&JSON.stringify(chosen.generation)===JSON.stringify(snapshot.generation)&&chosen.sourceEpoch===(snapshot.source_epoch??0)&&chosen.resets===(snapshot.resets??0);
 function persist(next:Entry[]){try{localStorage.setItem(key,JSON.stringify(next));setEntries(next);return true;}catch{notify('无法保存路线，请检查浏览器存储空间','error');return false;}}
 function save(){const label=name.trim();if(!label||!validPoints(route))return;if(entries.some(e=>e.name===label)){notify('路线名称已存在，请使用其他名称','warning');return;}const entry:Entry={id:globalThis.crypto.randomUUID(),name:label,points:route.map(p=>[...p]),generation:snapshot?.generation??null,sourceEpoch:snapshot?.source_epoch??null,resets:snapshot?.resets??null};if(persist([...entries,entry])){setSelected(entry.id);setName('');notify('路线已保存到当前浏览器','success');}}
 return <Box aria-label="路线库"><Stack spacing={1}>
  <Typography variant="subtitle2">保存的路线</Typography>
  <Stack direction="row" spacing={1}><TextField select size="small" label="选择路线" value={selected} onChange={e=>setSelected(e.target.value)} sx={{flex:1,minWidth:0}} slotProps={{inputLabel:{shrink:true},select:{displayEmpty:true}}}><MenuItem value="">请选择</MenuItem>{entries.map(e=><MenuItem key={e.id} value={e.id}>{e.name}</MenuItem>)}</TextField><Button size="small" variant="outlined" disabled={!chosen} onClick={()=>{if(chosen)setRoute(chosen.points.map(p=>[...p]));}}>载入</Button><Button size="small" color="error" disabled={!chosen} onClick={()=>setRemove(true)}>删除</Button></Stack>
  {chosen&&!sameSession&&<Typography variant="caption" color="warning.main">路线来自其他或未知定位会话，坐标系可能已变化。载入后请核对位置，再开始导航。</Typography>}
  <Stack direction="row" spacing={1}><TextField size="small" label="新路线名称" value={name} onChange={e=>setName(e.target.value)} slotProps={{htmlInput:{maxLength:80}}} sx={{flex:1,minWidth:0}}/><Button size="small" variant="outlined" disabled={!name.trim()||!validPoints(route)} onClick={save}>保存</Button></Stack>
  <Typography variant="caption" color="text.secondary">路线按场景和机器人保存在当前浏览器。</Typography>
 </Stack><Dialog open={remove} onClose={()=>setRemove(false)}><DialogTitle>删除路线</DialogTitle><DialogContent><DialogContentText>确定删除“{chosen?.name}”？当前绘制的路线不会改变。</DialogContentText></DialogContent><DialogActions><Button onClick={()=>setRemove(false)}>取消</Button><Button color="error" onClick={()=>{if(chosen&&persist(entries.filter(e=>e.id!==chosen.id)))setSelected('');setRemove(false);}}>删除</Button></DialogActions></Dialog></Box>;
}

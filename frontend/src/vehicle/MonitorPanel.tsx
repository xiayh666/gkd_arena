import {useRef,useState} from 'react';
import {Alert,Box,Button,Checkbox,IconButton,MenuItem,Slider,Stack,TextField,Tooltip,Typography} from '@mui/material';
import {Cable,Download,FileUp,Pause,Play,Square,Trash2} from 'lucide-react';
import {captureLimit} from './can';
import type {Monitor} from './useMonitor';
import type {DebugTools} from './useDebugTools';
import FrameBrowser from './FrameBrowser';
import MotorPanel from './MotorPanel';

function ReplayControls({monitor:m}:{monitor:Monitor}){
  if(!m.record)return null;
  const duration=m.record.duration;
  return <Stack direction="row" sx={{alignItems:'center',gap:2,px:1,py:.5,bgcolor:'action.hover',borderRadius:'8px'}}>
    <Tooltip title={m.playing?'暂停回放':'播放记录'}><span><IconButton aria-label={m.playing?'暂停回放':'播放记录'} onClick={m.togglePlay} disabled={!duration}>
      {m.playing?<Pause size={18}/>:<Play size={18}/>}</IconButton></span></Tooltip>
    <Typography noWrap sx={{maxWidth:'30%'}}>{m.record.file}</Typography>
    <Slider aria-label="回放时间" value={m.cursor} min={0} max={duration||1} step={Math.max(0.001,duration/10000)}
      onChange={(_,v)=>m.scrub(v as number)} disabled={!duration} size="small"/>
    <Typography variant="body2" sx={{whiteSpace:'nowrap',fontVariantNumeric:'tabular-nums'}}>{(m.cursor/1000).toFixed(2)} / {(duration/1000).toFixed(2)} s</Typography>
  </Stack>;
}

export default function MonitorPanel({v,monitor:m,motors}:{v:DebugTools;monitor:Monitor;motors:boolean}){
  const {active,state,snapshot:s,record}=m;
  const file=useRef<HTMLInputElement>(null);
  const buses=v.buses;
  const [chosen,setChosen]=useState<string[]>();
  const desired=v.robot?.can_buses||[];
  const common=buses.filter(b=>desired.includes(b));
  const selected=chosen?.filter(b=>buses.includes(b))??(common.length?common:buses);
  const waiting=state==='connected'&&!s.total;
  const stale=state==='connected'&&s.last!==undefined&&!m.paused&&s.now-s.last>1500;
  const status=m.paused?'显示已暂停，采集继续':record?'本地回放':state==='connecting'?'正在打开总线':
    waiting?'等待 CAN 帧':stale?'暂无新帧':state==='connected'?'正在采集':state==='stopped'?'已停止 · 最后读数':'未采集';
  const title=record?'关闭记录':'清空显示和记录';
  return <Stack sx={{boxSizing:'border-box',p:1.5,gap:1.25,height:'100%',minHeight:310,containerType:'inline-size'}}>
    <Stack direction="row" sx={{gap:.75,alignItems:'center',flexWrap:'wrap'}}>
      {v.readable&&!record&&(active?<>
        <Button variant="outlined" size="small" startIcon={<Square size={14}/>} onClick={m.stop}>停止采集</Button>
        {state==='connected'&&<Tooltip title={m.paused?'恢复实时显示':'暂停显示，继续采集'}>
          <IconButton size="small" aria-label={m.paused?'恢复实时显示':'暂停显示'} onClick={m.freeze}>{m.paused?<Play size={18}/>:<Pause size={18}/>}</IconButton>
        </Tooltip>}
      </>:buses.length?<>
        <TextField size="small" select label="CAN 总线" value={selected} onChange={e=>{
          const names=e.target.value as string|string[];setChosen(Array.isArray(names)?names:names.split(','));
        }} sx={{width:173}} slotProps={{select:{multiple:true,renderValue:values=>(values as string[]).join(', ')}}}>
          {buses.map(bus=><MenuItem key={bus} value={bus}><Checkbox size="small" checked={selected.includes(bus)}/>{bus}</MenuItem>)}
        </TextField>
        <Button size="small" variant="contained" disabled={!selected.length} startIcon={<Cable size={16}/>} onClick={()=>m.connect(selected)}>开始采集</Button>
      </>:<Typography color="text.secondary">NUC 未开放 CAN 接口</Typography>)}
      <Box sx={{flexGrow:1}}/>
      <input hidden type="file" ref={file} aria-label="选择 CAN 日志" accept=".log,.txt" onChange={e=>{
        const selected=e.target.files?.[0];e.target.value='';if(selected)void m.openLog(selected);
      }}/>
      {!active&&<Button size="small" startIcon={<FileUp size={17}/>} onClick={()=>file.current?.click()}>打开记录</Button>}
      {(s.total>0||record)&&<>
        <Tooltip title="导出 candump 日志"><IconButton size="small" aria-label="导出 CAN 日志" onClick={m.save}><Download size={17}/></IconButton></Tooltip>
        <Tooltip title={title}><IconButton size="small" aria-label={title} onClick={m.clear}><Trash2 size={17}/></IconButton></Tooltip>
      </>}
    </Stack>
    {m.error&&<Alert severity="warning" onClose={m.dismiss}>{m.error}</Alert>}
    {record&&<ReplayControls monitor={m}/>}
    {motors?<MotorPanel v={v} monitor={m}/>:<FrameBrowser monitor={m} robot={v.robot} mapping={v.mapping} initialMotor={v.motor}/>}
    <Stack component="footer" direction="row" sx={{alignItems:'center',flexWrap:'wrap',gap:1.5,typography:'body2',color:'text.secondary',fontVariantNumeric:'tabular-nums'}}>
      <Box role="status" sx={{display:'flex',alignItems:'center',gap:1}}>
        <Box sx={{width:8,height:8,borderRadius:'8px',bgcolor:stale?'warning.main':state==='connected'&&!!s.total?'success.main':'text.disabled'}}/>{status}
      </Box>
      {s.total>0&&<span>{s.total.toLocaleString()} 帧</span>}
      {!!s.dropped&&<Box color="warning.main">队列丢弃 {s.dropped} 帧</Box>}
      {!!s.invalid&&<Box color="warning.main">跳过 {s.invalid} 行</Box>}
      {!!s.overflow&&<Box color="warning.main">超出列表上限 {s.overflow} 帧</Box>}
      {!record&&s.total>captureLimit&&<span>保留最近 {captureLimit.toLocaleString()} 帧</span>}
      <Box sx={{flexGrow:1}}/><span>CAN 只读</span>
    </Stack>
  </Stack>;
}

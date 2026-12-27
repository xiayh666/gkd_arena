import {Box,Stack,Table,TableBody,TableCell,TableContainer,TableHead,TableRow,Typography} from '@mui/material';
import {Activity} from 'lucide-react';
import {partName} from '../robots/robot-definition';
import {hexId} from './can';
import {damiaoStatus} from './feedback';
import type {DebugTools} from './useDebugTools';
import type {Monitor} from './useMonitor';
import FrameInspector,{DriveReadings} from './FrameInspector';

export default function MotorPanel({v,monitor:m}:{v:DebugTools;monitor:Monitor}){
  const {robot,mapping}=v;
  if(!robot)return <Box sx={{p:2}}><Typography color="text.secondary">请选择有效的机器人数据来源。</Typography>
</Box>;
  const {motors,now}=m.snapshot;
  const selected=mapping.find(b=>b.motor.name===v.motor)??(!v.motor?mapping.find(b=>motors.get(b)?.feedback)??mapping[0]:undefined);
  const entry=selected&&motors.get(selected)?.feedback;
  const rows=robot.motors.slice().sort((a,b)=>a.bus.localeCompare(b.bus)||a.id-b.id);
  return <Box sx={{display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(258px,34%)',flex:1,minHeight:260,gap:1.5,
      '@container (max-width: 640px)':{gridTemplateColumns:'minmax(0,1fr)',gridTemplateRows:'minmax(270px,1fr) auto',minHeight:580}}}>
    <TableContainer sx={{border:1,borderColor:'divider',borderRadius:'8px'}}>
      <Table size="small" aria-label="电机反馈" stickyHeader sx={{'& td, & th':{px:1.25,py:1,whiteSpace:'nowrap',fontVariantNumeric:'tabular-nums'},'& th':{bgcolor:'#f5f1fa'}}}>
        <TableHead><TableRow><TableCell>电机</TableCell><TableCell>接口 / ID</TableCell><TableCell>反馈位置</TableCell><TableCell>反馈速度</TableCell><TableCell>反馈力矩</TableCell></TableRow></TableHead>
        <TableBody>
          {rows.map(motor=>{
            const b=mapping.find(link=>link.motor.name===motor.name);
            const raw=b&&motors.get(b)?.feedback;
            const historic=m.state==='stopped'?'上次反馈':m.paused?'已冻结':undefined;
            const stale=raw&&(historic||now-raw.seen>1500);
            const state=stale?(historic??'反馈过期'):b?.damiao?(raw?damiaoStatus(raw.frame):'暂无反馈'):undefined;
            const s=b&&raw?b.decode(raw.frame):[];
            const show=(index:number)=>{
              const item=s[index];
              if(!item)return '—';
              const unit=item.unit||(index===0?'计数':'');
              return item.value.toFixed(item.digits)+' '+unit;
            };
            return <TableRow key={motor.name} tabIndex={0} hover selected={motor.name===(v.motor??selected?.motor.name)} onClick={()=>v.selectMotor(motor.name)}
              aria-label={motor.name} sx={{cursor:'pointer','& td':{color:stale?'text.secondary':undefined}}}
              onKeyDown={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();v.selectMotor(motor.name);}}}>
              <TableCell>{b?.label??partName(motor.joint)}{state&&' · '+state}</TableCell>
              <TableCell>{motor.bus} / {motor.id}</TableCell>
              <TableCell>{!b?'未映射':show(0)}</TableCell><TableCell>{show(1)}</TableCell>
              <TableCell>{s[2]?.unit==='N·m'?show(2):'—'}</TableCell>
            </TableRow>;
          })}
        </TableBody>
      </Table>
    </TableContainer>
    <Box sx={{border:1,borderColor:'divider',borderRadius:'8px',overflow:'auto'}}>
      {entry?<FrameInspector key={entry.key} entry={entry} monitor={m} mapping={mapping} robot={robot}/>:
        <Stack spacing={2} sx={{p:2,alignItems:'flex-start'}}>
          <Activity size={23}/>
          <Typography>{selected?selected.label+' · '+selected.motor.model:v.motor??'等待反馈'}</Typography>
          {selected?.damiao&&<DriveReadings link={selected} monitor={m}/>}
          <Typography color="text.secondary" variant="body2">{selected?'等待 '+selected.motor.bus+' · 0x'+hexId(selected.id)+' 的反馈':'当前定义没有可用的反馈映射'}</Typography>
        </Stack>}
    </Box>
  </Box>;
}

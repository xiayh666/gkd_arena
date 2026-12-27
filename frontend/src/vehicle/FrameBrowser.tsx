import {useState} from 'react';
import {Box,Button,MenuItem,Stack,Table,TableBody,TableCell,TableContainer,TableHead,TableRow,TextField,Typography} from '@mui/material';
import {Activity,Search} from 'lucide-react';
import type {Definition} from '../api';
import {bytes,hexId,idText,type Reading} from './can';
import {motorFrame,type Binding} from './feedback';
import type {Monitor} from './useMonitor';
import FrameInspector from './FrameInspector';

export default function FrameBrowser({monitor:m,robot,mapping,initialMotor}:{
  monitor:Monitor;robot?:Definition;mapping:Binding[];initialMotor?:string;
}){
  const [selected,select]=useState('');
  const [filter,search]=useState('');
  const [bus,choose]=useState('');
  const [focus,focusMotor]=useState(initialMotor);
  const target=mapping.find(b=>b.motor.name===focus);
  const {readings,now}=m.snapshot;
  const buses=Array.from(new Set(readings.map(r=>r.frame.bus)));
  const currentBus=buses.includes(bus)?bus:'';
  const term=filter.trim().toLowerCase().replace(/^0x/,'');
  const rows=readings.map(r=>({...r,link:motorFrame(r.frame,mapping)?.link})).filter(({frame:f,link})=>
    (!currentBus||currentBus===f.bus)&&(!term||[f.bus,idText(f),f.data,link?.label,link?.motor.name,link?.motor.model]
      .join(' ').toLowerCase().includes(term)));
  const feedback=target&&m.snapshot.motors.get(target)?.feedback;
  const current=target?feedback&&rows.some(r=>r.key===feedback.key)?{...feedback,link:target}:undefined:
    rows.find(r=>r.key===selected)??rows[0];
  function pick(r:Reading){select(r.key);focusMotor(undefined);}
  const cell={fontFamily:'monospace',whiteSpace:'nowrap',fontSize:13};
  const box={border:1,borderColor:'divider',borderRadius:'12px',minWidth:0,minHeight:0,overflow:'hidden',bgcolor:'background.paper'};
  return <Box sx={{flex:1,minHeight:280,display:'grid',gap:1.5,
      gridTemplateColumns:'minmax(0,1fr) minmax(272px,34%)',gridTemplateRows:'minmax(0,1fr)',
      '@container (max-width: 640px)':{gridTemplateColumns:'minmax(0,1fr)',gridTemplateRows:'minmax(260px,1fr) auto',minHeight:550}}}>
    <Stack sx={box}>
      <Stack direction="row" sx={{gap:1,flexWrap:"wrap",alignItems:"center",p:1.5}}>
        <Typography variant="subtitle1" sx={{fontWeight:600,mr:'auto'}}>CAN 监视</Typography>
        <TextField size="small" sx={{width:185}} value={filter} onChange={e=>search(e.target.value)}
          placeholder="搜索 ID 或设备" slotProps={{htmlInput:{'aria-label':'搜索 CAN 帧'},input:{startAdornment:<Search style={{marginRight:8}} size={17}/>}}}/>
        {buses.length>1&&<TextField select size="small" label="总线" sx={{width:112}} value={currentBus} onChange={e=>choose(e.target.value)}
          slotProps={{select:{displayEmpty:true},inputLabel:{shrink:true}}}>
          <MenuItem value="">全部</MenuItem>{buses.map(name=><MenuItem key={name} value={name}>{name}</MenuItem>)}
        </TextField>}
      </Stack>
      {rows.length?<TableContainer sx={{flex:1}}>
        <Table stickyHeader size="small" aria-label="CAN 帧" sx={{'& th':{whiteSpace:'nowrap',bgcolor:'#f5f1fa'},'& td, & th':{px:1,py:1.1}}}>
          <TableHead><TableRow>
            <TableCell>总线</TableCell><TableCell>帧 ID</TableCell>{!!mapping.length&&<TableCell>设备</TableCell>}
            <TableCell>数据</TableCell><TableCell align="right">Hz</TableCell><TableCell align="right">帧数</TableCell>
          </TableRow></TableHead>
          <TableBody>{rows.map(r=>{
            const f=r.frame;
            const stale=m.state==='stopped'||m.paused||now-r.seen>1500;
            return <TableRow hover selected={current?.frame===r.frame} aria-selected={current?.frame===r.frame} key={r.key} tabIndex={0} sx={{cursor:'pointer'}}
              onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick(r);}}} onClick={()=>pick(r)}>
              <TableCell sx={cell}>{f.bus}</TableCell>
              <TableCell sx={{...cell,color:f.err?'error.main':'text.primary'}}>0x{idText(f)}{f.fd?' FD':f.err?' ERR':f.rtr?' RTR':''}</TableCell>
              {!!mapping.length&&<TableCell sx={{whiteSpace:'nowrap'}}>{r.link?.label||'—'}</TableCell>}
              <TableCell sx={{...cell,maxWidth:320,overflow:'hidden',textOverflow:'ellipsis',minWidth:182}}>
                {f.rtr?'R'+(f.dlc??0):!f.data?'—':bytes(f).map((v,i)=>{
                  const changed=!stale&&r.previous&&r.previous.data.slice(i*2,i*2+2)!==v;
                  return <span key={i} style={{color:changed?'#6750a4':undefined,fontWeight:changed?700:400}}>{i?' ':''}{v}</span>;
                })}
              </TableCell>
              <TableCell align="right" sx={cell}>{stale?'—':r.hz?.toFixed(1)??'—'}</TableCell>
              <TableCell align="right" sx={cell}>{r.count}</TableCell>
            </TableRow>;
          })}</TableBody>
        </Table>
      </TableContainer>:<Stack sx={{alignItems:"center",justifyContent:"center",gap:2,p:3,flex:1,color:'text.secondary'}}>
        <Activity size={32}/><Typography>{readings.length?'没有匹配的帧':m.state==='connecting'?'正在打开 CAN 总线':m.active?'等待总线数据':'选择数据来源开始采集，或打开本地记录'}</Typography>
        {readings.length>0&&<Button onClick={()=>{choose('');search('');}}>清除筛选</Button>}
      </Stack>}
    </Stack>
    <Box component="aside" aria-label="帧详情" sx={{...box,overflowY:'auto'}}>
      {mapping.length>0&&<Box sx={{px:2,pt:2}}>
        <TextField select size="small" label="定位电机反馈" fullWidth value={target?.motor.name??''} onChange={e=>{
          focusMotor(e.target.value);choose('');search('');select('');
        }} slotProps={{select:{displayEmpty:true},inputLabel:{shrink:true}}}>
          <MenuItem value="">跟随选中帧</MenuItem>
          {mapping.map(b=><MenuItem key={b.motor.name} value={b.motor.name}>{b.label} · {b.motor.bus} · 0x{hexId(b.id)}</MenuItem>)}
        </TextField>
      </Box>}
      {current?<FrameInspector key={current.key+'/'+(current.link?.motor.name||'')} entry={current} mapping={mapping} robot={robot} monitor={m}/>:
        <Box sx={{p:2}}>
          <Typography variant="subtitle1">{target?target.label+' · '+target.motor.model:'帧详情'}</Typography>
          <Typography sx={{mt:1}} color="text.secondary" variant="body2">{target?'未找到匹配的 '+target.motor.bus+' · 0x'+hexId(target.id)+' 反馈帧。':'选中一帧，查看数据和变化曲线。'}</Typography>
        </Box>}
    </Box>
  </Box>;
}

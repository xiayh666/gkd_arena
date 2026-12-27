import {lazy,Suspense,useMemo,useState} from 'react';
import {Box,Button,ButtonBase,Divider,LinearProgress,Stack,Tooltip,Typography} from '@mui/material';
import {Box as Cube} from 'lucide-react';
import {DownloadGate} from '../downloads/DownloadGate';
import {includedParts} from '../models/model-parts';
import type {Definition} from '../api';
import {damiaoModeLabels} from '../devices/damiao';
import {byte,commandFields,damiaoStatus,identify,motorFrame,type Binding,type Signal} from './feedback';
import {bytes,idText,traceLine,type Reading} from './can';
import type {Monitor} from './useMonitor';
import SignalPlot from './SignalPlot';
const RobotModel=lazy(()=>import('../robots/RobotModel'));

export function DriveReadings({link,monitor}:{link:Binding;monitor:Monitor}){
  const {motors,now}=monitor.snapshot;
  const {feedback,command,modeReply}=motors.get(link)??{};
  const configured=link.motor.drive?.control_mode;
  const history=monitor.state==='stopped'?'已停止':monitor.paused?'已冻结':undefined;
  const mark=(seen:number)=>history?' · '+history:now-seen>1500?' · 过期':'';
  const status=feedback?damiaoStatus(feedback.frame):'暂无反馈';
  const stale=feedback&&(history||now-feedback.seen>1500);
  return <Box component="dl" sx={{m:0,display:'grid',gridTemplateColumns:'auto 1fr',columnGap:1.5,rowGap:.5,typography:'body2',
    '& dt':{color:'text.secondary'},'& dd':{m:0,overflowWrap:'anywhere'}}}>
    <dt>装配预设</dt><dd>{configured?damiaoModeLabels[configured]:'未知'}</dd>
    <dt>最近运动指令</dt><dd>{command?damiaoModeLabels[command.mode]+' · 0x'+idText(command.frame)+mark(command.seen):'未观测到'}</dd>
    {modeReply&&<>
      <dt>{byte(modeReply.frame,2)===0x33?'模式读取应答':'模式写入回显'}</dt>
      <dd>{damiaoModeLabels[modeReply.mode]}{mark(modeReply.seen)}</dd>
    </>}
    <dt>反馈状态</dt>
    <Box component="dd" sx={{color:stale||!feedback?'text.secondary':(byte(feedback.frame,0)>>4)>1?'error.main':'text.primary'}}>
      {stale?(history??'反馈过期')+' · 上次'+status:status}
    </Box>
  </Box>;
}

function WireValues({fields}:{fields:Signal[]}){
  return <Box component="dl" sx={{m:0,display:'grid',gridTemplateColumns:'auto 1fr',columnGap:1.5,rowGap:.5,typography:'body2',
    '& dt':{color:'text.secondary'},'& dd':{m:0,overflowWrap:'anywhere',fontVariantNumeric:'tabular-nums'}}}>
    {fields.map(field=><Box key={field.name} sx={{display:'contents'}}>
      <dt>{field.name}</dt><dd>{field.value.toFixed(field.digits)} {field.unit}</dd>
    </Box>)}
  </Box>;
}

function PartView({robot,binding}:{robot:Definition;binding:Binding}){
  const [show,open]=useState(false);
  const parts=useMemo(()=>includedParts('motor:'+binding.motor.name,robot,null),[binding,robot]);
  if(!robot.visual?.url||!parts.length)return null;
  return <Box>
    <Button size="small" color="primary" onClick={()=>open(!show)} aria-expanded={show} startIcon={<Cube size={17}/>}>{show?'收起模型':'在模型中定位'}</Button>
    {show&&<Box sx={{height:260,position:'relative',overflow:'hidden',borderRadius:'8px',border:1,borderColor:'divider'}}>
      <DownloadGate urls={[robot.visual.url]} subject={robot.definition_id} onDefer={()=>open(false)}>
        <Suspense fallback={<LinearProgress/>}><RobotModel key={robot.visual.url} name={robot.definition_id} visual={robot.visual} compact selectedParts={parts}/></Suspense>
      </DownloadGate>
    </Box>}
  </Box>;
}

export default function FrameInspector({entry,monitor,mapping,robot}:{
  entry:Pick<Reading,'frame'|'key'|'seen'>;monitor:Monitor;mapping:Binding[];robot?:Definition;
}){
  const [signal,select]=useState({kind:'feedback',index:0});
  const {frame:f}=entry;
  const match=motorFrame(f,mapping);
  const link=match?.kind==='feedback'?match.link:undefined;
  const device=match?.link;
  const observed=device&&monitor.snapshot.motors.get(device);
  const paired=match?.kind==='candidate'&&observed?.reply===f;
  const category=match?.kind==='command'?damiaoModeLabels[match.mode]+'指令':
    match?.kind==='request'?(byte(f,2)===0x33?'读取寄存器':'写入寄存器'):
    match?.kind==='candidate'?(paired?
      (byte(f,2)===0x33?'寄存器读取应答':'寄存器写入回显'):'疑似寄存器应答，未解码'):
    link?'反馈帧':undefined;
  const ranges=link?.damiao??(match?.kind==='command'&&match.mode==='mit'?device?.damiao:undefined);
  const fields=link?.decode(f)??[];
  const data=bytes(f);
  const feedback=signal.kind==='feedback'&&!!fields[signal.index];
  const index=feedback||signal.kind==='byte'&&signal.index<data.length?signal.index:0;
  const selected=feedback?fields[index]:{name:'字节 '+index,unit:'',digits:0};
  const samples=monitor.series(entry.key).flatMap(frame=>{
    if(feedback&&link){
      if(identify(frame,mapping)!==link)return [];
      return [{us:frame.us,value:link.decode(frame)[index].value}];
    }
    return frame.data.length>2*index?[{us:frame.us,value:byte(frame,index)}]:[];
  });
  return <Stack sx={{gap:1.5,p:1.5}}>
    <Box>
      <Typography variant="subtitle1" sx={{fontWeight:600,overflowWrap:'anywhere'}}>{device?.label??(f.err?'错误帧':f.rtr?'远程帧':f.fd?'CAN FD':f.ext?'扩展帧':'标准帧')}</Typography>
      <Typography variant="body2" color="text.secondary">{f.bus} · 0x{idText(f)}{device&&' · ID '+device.motor.id}</Typography>
      {device&&<Typography variant="body2" color="text.secondary">{device.motor.model} · {monitor.origin}{category&&' · '+category}</Typography>}
    </Box>
    {link?.damiao&&<DriveReadings link={link} monitor={monitor}/>}
    {match?.kind==='command'&&<WireValues fields={commandFields(f,match)}/>}
    {paired&&observed?.modeReply?.frame===f&&<Typography variant="body2">
      {byte(f,2)===0x33?'模式读取应答':'模式写入回显'} · {damiaoModeLabels[observed.modeReply.mode]}
    </Typography>}
    {(match?.kind==='request'||paired)&&<Typography variant="body2" color="text.secondary">
      寄存器地址 0x{f.data.slice(6,8)} · 操作码 0x{f.data.slice(4,6)}
    </Typography>}
    {ranges&&<Typography variant="caption" color="text.secondary" sx={{overflowWrap:'anywhere'}}>
      协议量程取自装配和型号 · ±{Number(ranges.position.toPrecision(6))} rad · ±{Number(ranges.velocity.toPrecision(6))} rad/s · ±{ranges.torque} N·m
    </Typography>}
    {link&&<Box sx={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:.75}}>
      {fields.map((item,i)=><ButtonBase key={item.name} aria-pressed={feedback&&i===index} onClick={()=>select({kind:'feedback',index:i})}
        sx={{alignItems:'flex-start',flexDirection:'column',borderRadius:'8px',px:1,py:.75,bgcolor:feedback&&i===index?'#eee7fc':'action.hover',color:feedback&&i===index?'primary.main':'text.primary',fontVariantNumeric:'tabular-nums'}}>
        <Typography variant="body2" color="text.secondary">{item.name}</Typography>
        <Typography variant="body2" sx={{fontWeight:500}}>{item.value.toFixed(item.digits)} {item.unit}</Typography>
      </ButtonBase>)}
    </Box>}
    {data.length>0&&<Box>
      <Stack direction="row" sx={{flexWrap:"wrap",gap:.5}}>
        {data.map((v,i)=><Tooltip key={i} title={'字节 '+i+' · '+parseInt(v,16).toString(2).padStart(8,'0')}>
          <ButtonBase onClick={()=>select({kind:'byte',index:i})} aria-label={'字节 '+i} aria-pressed={!feedback&&index===i}
            sx={{fontFamily:'monospace',borderRadius:'6px',px:.5,py:.5,fontSize:13,bgcolor:!feedback&&index===i?'primary.main':'action.hover',color:!feedback&&index===i?'primary.contrastText':'text.primary'}}>{v}</ButtonBase>
        </Tooltip>)}
      </Stack>
      <SignalPlot series={samples} label={selected.name} digits={selected.digits} unit={selected.unit}/>
    </Box>}
    {link&&robot&&<PartView robot={robot} binding={link}/>}
    <Divider/>
    <Typography variant="body2" color="text.secondary" sx={{fontFamily:'monospace',overflowWrap:'anywhere',userSelect:'all'}}>{traceLine(f)}</Typography>
  </Stack>;
}

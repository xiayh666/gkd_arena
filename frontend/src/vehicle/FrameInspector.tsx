import {lazy,Suspense,useMemo,useState} from 'react';
import {Box,Button,ButtonBase,Divider,LinearProgress,Stack,Tooltip,Typography} from '@mui/material';
import {Box as Cube} from 'lucide-react';
import {DownloadGate} from '../downloads/DownloadGate';
import {includedParts} from '../models/model-parts';
import type {Definition} from '../api';
import {byte,identify,type Binding} from './feedback';
import {bytes,idText,traceLine,type Reading} from './can';
import type {Monitor} from './useMonitor';
import SignalPlot from './SignalPlot';
const RobotModel=lazy(()=>import('../robots/RobotModel'));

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
  entry:Reading;monitor:Monitor;mapping:Binding[];robot?:Definition;
}){
  const [signal,select]=useState({kind:'feedback',index:0});
  const {frame:f}=entry;
  const link=identify(f,mapping);
  const fields=link?.decode(f)??[];
  const data=bytes(f);
  const physical=signal.kind==='feedback'&&!!fields[signal.index];
  const index=physical||signal.kind==='byte'&&signal.index<data.length?signal.index:0;
  const selected=physical?fields[index]:{name:'字节 '+index,unit:'',digits:0};
  const samples=monitor.series(entry.key).flatMap(frame=>{
    if(physical&&link){
      if(identify(frame,mapping)!==link)return [];
      return [{us:frame.us,value:link.decode(frame)[index].value}];
    }
    return frame.data.length>2*index?[{us:frame.us,value:byte(frame,index)}]:[];
  });
  return <Stack sx={{gap:1.5,p:1.5}}>
    <Box>
      <Typography variant="subtitle1" sx={{fontWeight:600,overflowWrap:'anywhere'}}>{link?.label??(f.err?'错误帧':f.rtr?'远程帧':f.fd?'CAN FD':f.ext?'扩展帧':'标准帧')}</Typography>
      <Typography variant="body2" color="text.secondary">{f.bus} · 0x{idText(f)}{link&&' · ID '+link.motor.id}</Typography>
      {link&&<Typography variant="body2" color="text.secondary">{link.motor.model}</Typography>}
    </Box>
    {link&&<Box sx={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:.75}}>
      {fields.map((item,i)=><ButtonBase key={item.name} aria-pressed={physical&&i===index} onClick={()=>select({kind:'feedback',index:i})}
        sx={{alignItems:'flex-start',flexDirection:'column',borderRadius:'8px',px:1,py:.75,bgcolor:physical&&i===index?'#eee7fc':'action.hover',color:physical&&i===index?'primary.main':'text.primary',fontVariantNumeric:'tabular-nums'}}>
        <Typography variant="body2" color="text.secondary">{item.name}</Typography>
        <Typography variant="body2" sx={{fontWeight:500}}>{item.value.toFixed(item.digits)} {item.unit}</Typography>
      </ButtonBase>)}
    </Box>}
    {data.length>0&&<Box>
      <Stack direction="row" sx={{flexWrap:"wrap",gap:.5}}>
        {data.map((v,i)=><Tooltip key={i} title={'字节 '+i+' · '+parseInt(v,16).toString(2).padStart(8,'0')}>
          <ButtonBase onClick={()=>select({kind:'byte',index:i})} aria-label={'字节 '+i} aria-pressed={!physical&&index===i}
            sx={{fontFamily:'monospace',borderRadius:'6px',px:.5,py:.5,fontSize:13,bgcolor:!physical&&index===i?'primary.main':'action.hover',color:!physical&&index===i?'primary.contrastText':'text.primary'}}>{v}</ButtonBase>
        </Tooltip>)}
      </Stack>
      <SignalPlot series={samples} label={selected.name} digits={selected.digits} unit={selected.unit}/>
    </Box>}
    {link&&robot&&<PartView robot={robot} binding={link}/>}
    <Divider/>
    <Typography variant="body2" color="text.secondary" sx={{fontFamily:'monospace',overflowWrap:'anywhere',userSelect:'all'}}>{traceLine(f)}</Typography>
  </Stack>;
}

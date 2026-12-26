import {useEffect, useRef} from 'react';
import {Box, List, ListItemButton, ListItemText, Stack, Tooltip, Typography} from '@mui/material';
import {Crosshair} from 'lucide-react';
import PropertySection from '../ui/PropertySection';
import type {RobotEntity} from './scene-objects';

export default function SceneDevices({target, motor, focusMotor}:{
  target:RobotEntity; motor?:string; focusMotor:(name:string)=>void;
}) {
  const d=target.definition;
  const current=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(motor)current.current?.scrollIntoView?.({block:'nearest'});},[motor,target.key]);
  if (!d) return null;
  const buses = [...new Set([...d.can_buses,...d.motors.map(m=>m.bus)])];
  return <Stack spacing={2.5} sx={{p:2}}>
    {buses.map(bus=><PropertySection key={bus} title={bus}>
      <List dense disablePadding>
        {d.motors.filter(m=>m.bus===bus).sort((a,b)=>a.id-b.id).map(m=>{
          const mapped = !!target.parts[m.name]?.length;
          const text = <ListItemText primary={m.name} secondary={m.model+' · ID '+m.id} sx={{overflowWrap:'anywhere'}}/>;
          return mapped ? <Tooltip key={m.name} title={'高亮 '+m.joint}>
            <ListItemButton ref={m.name===motor?current:undefined} selected={m.name===motor}
              aria-label={'定位电机 '+m.name} aria-pressed={m.name===motor} onClick={()=>focusMotor(m.name)}
              sx={{borderRadius:1,px:1,mx:-1,gap:.75}}>{text}<Crosshair size={16}/></ListItemButton>
          </Tooltip> : <Box key={m.name} sx={{py:.5}}>{text}</Box>;
        })}
        {d.electromagnets?.filter(m=>m.bus===bus).map(m=><ListItemText key={m.name} primary={m.name}
          secondary={'ID '+m.command_id+' · bit '+m.bit}/>)}
        {!d.motors.some(m=>m.bus===bus)&&!d.electromagnets?.some(m=>m.bus===bus)&&<Typography variant="body2" color="text.secondary">无挂载设备</Typography>}
      </List>
    </PropertySection>)}
    {(d.imus.length>0||d.remotes.length>0||d.serial_ports.length>0)&&<PropertySection title="串口">
      {[...d.imus,...d.remotes].map(r=><ListItemText key={r.name} primary={r.name} secondary={r.serial_port}/>)}
      {d.serial_ports.filter(port=>![...d.imus,...d.remotes].some(r=>r.serial_port===port)).map(port=><Typography key={port} variant="body2">{port}</Typography>)}
    </PropertySection>}
  </Stack>;
}

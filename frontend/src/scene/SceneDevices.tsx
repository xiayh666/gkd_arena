import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {Box, ButtonBase, Collapse, List, Tooltip, Typography, useTheme} from '@mui/material';
import {ChevronRight, CircleAlert, Cpu, Crosshair, Magnet, Radio, Unplug} from 'lucide-react';
import type {Definition} from '../api';
import MotorIcon from '../devices/MotorIcon';
import type {MotorFault} from '../simulation/motorFaults';
import MotorFaultControls, {motorFaultLabels, type MotorFaultControlsPort} from './MotorFaultControls';
import type {RobotEntity} from './scene-objects';

function ConnectionGroup({title, count, faults = 0, selected, focusRequest, children}: {
  title: string; count: number; faults?: number; selected?: string; focusRequest?: number; children: ReactNode;
}) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(true);
  const {transitions} = useTheme();
  const reveal = () => list.current?.querySelector('[aria-pressed="true"]')?.closest('li')?.scrollIntoView?.({block:'nearest'});
  // Selection can also come from the viewport or a fault in the status bar.
  useEffect(() => {
    if (!selected) return;
    setOpen(true);
    reveal();
  }, [selected, focusRequest]);
  return <Box component="section" aria-label={title} sx={{
    '& + section': {mt:.75, borderTop:1, borderColor:'divider', pt:.75},
  }}>
    <Box component="h3" sx={{m:0}}>
      <ButtonBase aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        sx={{width:'100%', display:'flex', gap:.75, px:.75, minHeight:36, color:'primary.main',
          borderRadius:'8px', '&:hover':{bgcolor:'action.hover'}, '&.Mui-focusVisible':focusRing}}>
        <ChevronRight size={15} aria-hidden style={{flexShrink:0, transform:open?'rotate(90deg)':'none',
          transition:transitions.create('transform', {duration:transitions.duration.shorter})}}/>
        <Typography component="span" variant="subtitle2" sx={{flex:1, textAlign:'left', fontSize:13,
          fontWeight:600, overflowWrap:'anywhere'}}>{title}</Typography>
        {!!faults && <Typography component="span" variant="caption" color="error" sx={{
          display:'flex', alignItems:'center', gap:.5, fontWeight:600,
        }}>
          <CircleAlert size={14} aria-hidden/>{faults} 项故障
        </Typography>}
        <Typography component="span" variant="caption" color="text.secondary"
          sx={{fontVariantNumeric:'tabular-nums', mr:.5}}>{count}</Typography>
      </ButtonBase>
    </Box>
    <Collapse in={open} timeout={transitions.duration.shorter} id={id} onEntered={reveal} aria-hidden={!open}>
      <List ref={list} disablePadding aria-label={title}>
        {count ? children : <Typography component="li" variant="caption" color="text.secondary"
          sx={{pl:4.5, py:.75}}>无挂载设备</Typography>}
      </List>
    </Collapse>
  </Box>;
}

const focusRing = {outline:'2px solid', outlineColor:'primary.main', outlineOffset:-2};
const rowStyle = {
  width:'100%', display:'grid', textAlign:'left', alignItems:'center', gap:1,
  gridTemplateColumns:'20px minmax(0,1fr) auto', minHeight:44, px:1, py:.75,
  borderRadius:'8px', overflowWrap:'anywhere',
  '@container (max-width: 212px)': {
    gridTemplateColumns:'18px minmax(0,1fr)', rowGap:0,
    '& .connection-address':{gridColumn:2, justifySelf:'start', maxWidth:'100%'},
  },
} as const;

function DeviceLabel({icon, name, detail, address, fault}: {
  icon: ReactNode; name: string; detail: string; address: string; fault?: string;
}) {
  return <>
    <Box component="span" aria-hidden sx={{display:'grid', placeItems:'center', color:fault?'error.main':'text.secondary'}}>
      {fault ? <CircleAlert size={17}/> : icon}
    </Box>
    <Box component="span" sx={{minWidth:0}}>
      <Typography component="span" sx={{display:'block', lineHeight:1.4, fontSize:13, fontWeight:500}}>{name}</Typography>
      <Typography component="span" variant="caption" color="text.secondary" sx={{display:'block', lineHeight:1.45}}>
        {detail}
        {fault && <Box component="span" sx={{display:'inline-block', ml:.75, color:'error.main'}}>{fault}</Box>}
      </Typography>
    </Box>
    <Typography component="span" className="connection-address" variant="caption" color="text.secondary"
      sx={{justifySelf:'end', fontVariantNumeric:'tabular-nums', maxWidth:'10ch', lineHeight:1.4}}>
      {address}
    </Typography>
  </>;
}

type Props = {
  target: RobotEntity;
  motor?: string;
  focusRequest?: number;
  focusMotor: (name:string) => void;
  faults?: MotorFaultControlsPort;
};

function MotorRow({target, motor, focusMotor, faults, device, fault}: Props & {
  device: Definition['motors'][number]; fault?: MotorFault;
}) {
  const {name, model, joint, id} = device;
  const selected = motor === name;
  const mapped = !!target.parts[name]?.length;
  const content = <DeviceLabel name={name} detail={model} address={'ID ' + id}
    fault={fault && motorFaultLabels[fault]} icon={mapped && selected ? <Crosshair size={17}/> : <MotorIcon size={18}/>}/>;
  return <li>
    {mapped || faults ? <Tooltip describeChild title={mapped ? '高亮 ' + joint : '选择电机'} placement="left">
      <ButtonBase aria-label={(mapped ? '定位电机 ' : '选择电机 ') + name} aria-pressed={selected}
        aria-description={[model, 'ID ' + id, fault && motorFaultLabels[fault]].filter(Boolean).join(' · ')}
        onClick={() => focusMotor(name)}
        sx={{...rowStyle, color:selected?'primary.main':'text.primary',
          bgcolor:selected?'action.selected':undefined, '&:hover':{bgcolor:'action.hover'},
          '&.Mui-focusVisible':focusRing}}>
        {content}
      </ButtonBase>
    </Tooltip> : <Box sx={rowStyle}>{content}</Box>}
    {selected && faults && <MotorFaultControls motor={name} robot={target.id} fault={fault ?? 'none'} port={faults}/>}
  </li>;
}

export default function SceneDevices(props: Props) {
  const {target, motor, faults} = props;
  const d = target.definition;
  if (!d) return null;
  const magnets = d.electromagnets ?? [];
  const buses = new Set([...d.can_buses, ...d.motors.map(m => m.bus), ...magnets.map(m => m.bus)]);
  const serial = [
    ...d.imus.map(item => ({...item, kind:'IMU', Icon:Cpu})),
    ...d.remotes.map(item => ({...item, kind:'遥控接收器', Icon:Radio})),
  ];
  const emptyPorts = d.serial_ports.filter(port => !serial.some(item => item.serial_port === port));
  const affected = new Map(faults?.states.filter(item => item.robot === target.id).map(item => [item.motor, item.fault] as const));
  return <Box key={target.key} sx={{px:1.25, pt:.5, pb:1.5, '@container (max-width: 280px)':{px:.5}}}>
    {Array.from(buses, bus => {
      const motors = d.motors.filter(m => m.bus === bus).sort((a,b) => a.id - b.id);
      const attached = magnets.filter(m => m.bus === bus);
      return <ConnectionGroup key={'can:' + bus} title={'CAN · ' + bus}
        count={motors.length + attached.length} faults={motors.filter(m => affected.has(m.name)).length}
        selected={motors.find(m => m.name === motor)?.name} focusRequest={props.focusRequest}>
        {motors.map(device => <MotorRow key={device.name} {...props} device={device} fault={affected.get(device.name)}/>)}
        {attached.map(m => <Box component="li" key={'magnet:' + m.name} sx={rowStyle}>
          <DeviceLabel icon={<Magnet size={17}/>} name={m.name} detail={'电磁铁 · bit ' + m.bit}
            address={'ID ' + m.command_id}/>
        </Box>)}
      </ConnectionGroup>;
    })}
    {(serial.length > 0 || emptyPorts.length > 0) &&
      <ConnectionGroup title="串口" count={serial.length + emptyPorts.length}>
        {serial.map(({name, kind, Icon, serial_port}) => <Box component="li" key={kind + ':' + name} sx={rowStyle}>
          <DeviceLabel icon={<Icon size={17}/>} name={name} detail={kind} address={serial_port}/>
        </Box>)}
        {emptyPorts.map(port => <Box component="li" key={port} sx={rowStyle}>
          <DeviceLabel icon={<Unplug size={17}/>} name={port} detail="未分配" address=""/>
        </Box>)}
      </ConnectionGroup>}
  </Box>;
}

import {Button, MenuItem, Stack, TextField, Tooltip} from '@mui/material';
import {RotateCcw} from 'lucide-react';
import type {MotorFault, MotorFaultState} from '../simulation/motorFaults';

export const motorFaultLabels: Record<MotorFault, string> = {
  none: '无模拟故障',
  powerLoss: '模拟断电',
  communicationLoss: '模拟通讯中断',
  frameError: '模拟通讯错误',
};

export type MotorFaultControlsPort = {
  states: readonly MotorFaultState[];
  pending: boolean;
  set: (robot: string, motor: string, fault: MotorFault) => Promise<void>;
  reset: () => Promise<void>;
};

export default function MotorFaultControls({motor, robot, fault, port}: {
  motor: string;
  robot: string;
  fault: MotorFault;
  port: MotorFaultControlsPort;
}) {
  return <Stack spacing={.5} sx={{pt:1.5, pb:1, pl:4.5, pr:1,
    '@container (max-width: 240px)':{pl:1}}}>
    <TextField select fullWidth size="small" label="电机仿真故障" value={fault} disabled={port.pending}
      sx={{'& .MuiOutlinedInput-root':{fontSize:13, borderRadius:'8px'},
        '& .MuiSelect-select':{py:1, color:fault==='none'?'text.secondary':'error.main'}}}
      onChange={event => void port.set(robot, motor, event.target.value as MotorFault)}>
      {Object.entries(motorFaultLabels).map(([value, label]) => <MenuItem value={value} key={value}>{label}</MenuItem>)}
    </TextField>
    {port.states.length > 0 && <Tooltip describeChild title={'清除本次仿真中所有机器人的 ' + port.states.length + ' 项模拟故障'}>
      <span><Button size="small" disabled={port.pending} startIcon={<RotateCcw size={14}/>}
        sx={{px:.75, borderRadius:'8px', fontSize:12, textAlign:'left'}}
        onClick={() => void port.reset()}>清除全部模拟故障</Button></span>
    </Tooltip>}
  </Stack>;
}

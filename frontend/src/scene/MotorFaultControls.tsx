import {Button, MenuItem, Stack, TextField, Typography} from '@mui/material';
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

export default function MotorFaultControls({motor, robot, port}: {
  motor: string;
  robot: string;
  port: MotorFaultControlsPort;
}) {
  const fault = port.states.find(item => item.robot === robot && item.motor === motor)?.fault ?? 'none';
  return <Stack spacing={1} sx={{py:1}}>
    <TextField select fullWidth size="small" label="电机仿真故障" value={fault} disabled={port.pending}
      onChange={event => void port.set(robot, motor, event.target.value as MotorFault)}>
      {Object.entries(motorFaultLabels).map(([value, label]) => <MenuItem value={value} key={value}>{label}</MenuItem>)}
    </TextField>
    <Typography variant="caption" color="text.secondary">仅作用于本次浏览器仿真</Typography>
    {port.states.length > 0 && <Button size="small" disabled={port.pending}
      onClick={() => void port.reset()}>清除全部模拟故障</Button>}
  </Stack>;
}

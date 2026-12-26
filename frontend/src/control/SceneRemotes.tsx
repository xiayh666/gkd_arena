import {useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {MenuItem, Stack, TextField, Typography} from '@mui/material';
import {operatorControls, supportsTeaching} from '../robots/robot-definition';
import type {RobotEntity} from '../scene/scene-objects';
import {remoteBlocker, type RunActions} from '../scene/SceneRuntime';
import RobotControl from './RobotControl';

type Props = {
  target:RobotEntity;
  run:RunActions;
  remoteHost:HTMLElement|null;
  teachingHost:HTMLElement|null;
};

// Both docks share one receiver, input lease and sequence counter. Hidden
// panels supply no host. Hiding the last panel releases the lease.
export default function SceneRemotes({target,run,remoteHost,teachingHost}:Props) {
  const [chosen,setChosen]=useState('');
  const definition = target.endpoint ?? target.definition;
  if (!definition) return null;
  const receivers = definition.remotes;
  const receiver = receivers.length===1 ? receivers[0] : receivers.find(r=>r.name===chosen);
  const reason = remoteBlocker(target,run);
  const teaching = !!teachingHost && supportsTeaching(definition);
  const choose = receivers.length>1 && <TextField label="接收器" select size="small"
    value={receiver?.name??''} onChange={e=>setChosen(e.target.value)} sx={{m:1.5}}>
    {receivers.map(r=><MenuItem key={r.name} value={r.name}>{r.name} · {r.serial_port}</MenuItem>)}
  </TextField>;
  const panels = (remote:ReactNode, arm:ReactNode) => <>
    {remoteHost && createPortal(<Stack>
      {choose}
      {remote}
      {reason && <Typography variant="caption" color="text.secondary" sx={{px:2,pb:1.5}}>{reason}</Typography>}
    </Stack>,remoteHost)}
    {teachingHost && teaching && createPortal(<Stack sx={{height:'100%'}}>
      {!remoteHost && choose}
      {arm}
    </Stack>,teachingHost)}
  </>;
  if (!receiver) return panels(null,null);
  return <RobotControl key={receiver.name} robot={target.id} receiver={receiver.name}
    response={run.response}
    {...operatorControls(definition)} receiverLabel={receiver.name}
    beforeClaim={run.checkRuntime} enabled={!!(remoteHost || teaching) && !run.disabled && !!target.endpoint && !reason}
    remoteVisible={!!remoteHost} teachingVisible={teaching} renderPanels={panels}/>;
}

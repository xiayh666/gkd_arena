import {Box, CircularProgress, IconButton, Tooltip} from '@mui/material';
import {Pause, Play, Square, type LucideIcon} from 'lucide-react';

type Props = {
  browser:boolean;
  phase:string;
  restart:boolean;
  start?:()=>void;
  stop?:()=>void;
  togglePause?:()=>void;
  paused?:boolean;
  unavailable?:string;
};

export default function SceneTransport({browser, phase, restart, start, stop, togglePause, paused, unavailable}:Props) {
  const subject = browser ? '仿真' : '场景';
  const starting = phase === 'starting';
  const stopping = phase === 'stopping';
  const live = phase === 'running' || phase === 'software_running';
  const suspended = browser && live && !!paused;
  const playing = live && !suspended && !(restart && !browser);
  const playLabel = suspended ? '继续仿真' : starting ? '正在启动…' : playing ? subject+'运行中'
    : (restart ? '重新启动' : '启动') + subject;

  return <Box role="group" aria-label="运行控制" className="simulation-transport">
    <TransportButton label={playLabel} hint={unavailable} icon={Play} active={playing} busy={starting}
      action={suspended ? togglePause : starting || stopping || playing ? undefined : start}/>
    {browser && <TransportButton label="暂停仿真" hint={suspended ? '已暂停，点击播放继续仿真' : undefined}
      icon={Pause} active={suspended} action={playing ? togglePause : undefined}/>}
    <TransportButton label={browser && starting ? '取消启动' : stopping ? '正在停止…' : '停止'+subject}
      icon={Square} busy={stopping} action={stopping ? undefined : stop}/>
  </Box>;
}

function TransportButton({label, hint, icon:Icon, active, busy, action}:{
  label:string; hint?:string; icon:LucideIcon; active?:boolean; busy?:boolean; action?:()=>void;
}) {
  const stop = Icon === Square;
  return <Tooltip title={hint ?? label} describeChild>
    <span>
      <IconButton aria-label={label} aria-description={hint} aria-pressed={active} aria-busy={busy || undefined}
        disabled={!action} onClick={action} size="small"
        sx={{
          width:40, height:30, borderRadius:'6px',
          color:stop ? 'error.main' : Icon === Play ? 'primary.main' : 'text.primary',
          '&:hover':{bgcolor:stop ? '#ffebed' : 'action.selected'},
          ...(active && {'&.Mui-disabled':{bgcolor:'primary.main', color:'primary.contrastText'}}),
          ...(busy && {'&.Mui-disabled':{color:'primary.main', bgcolor:'action.selected'}}),
        }}>
        {busy ? <CircularProgress aria-hidden color="inherit" size={15} thickness={5}/>
          : <Icon aria-hidden size={16} fill="currentColor" strokeWidth={1.6}/>}
      </IconButton>
    </span>
  </Tooltip>;
}

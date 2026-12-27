import {useEffect, useState, type ReactNode} from 'react';
import {Box, IconButton, Tooltip, Typography, type IconButtonProps} from '@mui/material';
import {
  Activity, Blend, CircleAlert, CircleHelp, CirclePause, CirclePlay, CircleStop, Cpu, FileCheck,
  FileClock, Gauge, LoaderCircle, Monitor, Pause, Save, Timer, Unplug, Wifi, WifiOff, type LucideIcon,
} from 'lucide-react';
import {phase} from '../api';
import {controllersFor, type RobotBinding} from '../robots/robot-issues';
import type {LiveView} from '../simulation/runtime';

type Reading = {run: LiveView; seconds: string; speed?: string; contacts: number};

function Metric({icon: Icon, label, value, hideBelow}: {
  icon: LucideIcon; label: string; value: string; hideBelow: number;
}) {
  const description = label + '：' + value;
  return <Tooltip title={description} describeChild>
    <Typography component="span" variant="caption" role="img" tabIndex={0} aria-label={description} sx={{
      display: 'inline-flex', alignItems: 'center', gap: .5, mx: .75, whiteSpace: 'nowrap',
      fontVariantNumeric: 'tabular-nums', borderRadius: '4px',
      '&:focus-visible': {outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2},
      ['@container project (max-width: ' + hideBelow + 'px)']: {display: 'none'},
    }}>
      <Icon size={15} aria-hidden/>{value}
    </Typography>
  </Tooltip>;
}

function SimulationTime({run, paused}: {run: LiveView; paused: boolean}) {
  const [reading, setReading] = useState<Reading>();
  useEffect(() => {
    let previous: {wall: number; ms: number; paused: boolean} | undefined;
    return run.subscribe(frame => {
      const wall = performance.now();
      let speed: string | undefined;
      if (previous && previous.paused === frame.paused && previous.ms <= frame.ms) {
        const elapsed = wall - previous.wall;
        if (elapsed < 500) return;
        if (!frame.paused) speed = ((frame.ms - previous.ms) / elapsed).toFixed(2) + '×';
      }
      setReading({run, seconds: (frame.ms / 1000).toFixed(1), speed, contacts: frame.contacts});
      previous = {wall, ms: frame.ms, paused: frame.paused};
    });
  }, [run, paused]);
  if (reading?.run !== run) return null;
  return <>
    <Metric icon={Timer} label="仿真时间" value={reading.seconds + ' s'} hideBelow={340}/>
    {!paused && reading.speed && <Metric icon={Gauge} label="实际运行倍率" value={reading.speed} hideBelow={420}/>}
    <Metric icon={Blend} label="接触点" value={String(reading.contacts)} hideBelow={500}/>
  </>;
}

function StatusButton({title, label, icon: Icon, color = 'inherit', onClick}: {
  title: string; label: string; icon: LucideIcon;
  color?: IconButtonProps['color']; onClick: () => void;
}) {
  return <Tooltip title={label + ' · ' + title} describeChild>
    <IconButton aria-label={label} color={color} onClick={onClick} size="small">
      <Icon size={17} aria-hidden/>
    </IconButton>
  </Tooltip>;
}

type Panel = 'console' | 'viewport';
interface Props {
  connected?: boolean;
  local?: boolean;
  browser?: boolean;
  simulation?: LiveView;
  robots?: readonly RobotBinding[];
  dirty: boolean;
  applied: boolean;
  working: boolean;
  scenePhase: string;
  physicsRunning: boolean;
  robotStatus: ReactNode;
  onNavigate: (panel: Panel) => void;
  onOpenScenes: () => void;
}

export default function SceneStatusBar({
  connected, local, browser, simulation, robots = [], dirty, applied, working,
  scenePhase, physicsRunning, robotStatus, onNavigate, onOpenScenes,
}: Props) {
  const connection = connected === undefined ? '连接状态未知' : connected ? '已连接' : '未连接';
  const document = working ? '处理中' : dirty ? '未保存' : browser ? '已保存' : applied ? '已加载' : '待加载';
  const offline = !browser && connected === false;
  const unbound = !applied && !(browser && ['failed', 'stopped'].includes(scenePhase));
  const available = !offline && !unbound && scenePhase !== 'unknown';
  const pending = available && ['starting', 'stopping'].includes(scenePhase);
  const running = available && ['running', 'software_running'].includes(scenePhase);
  const failed = available && scenePhase === 'failed';
  const stepping = running && scenePhase === 'running' && physicsRunning;
  const paused = available && !!browser && scenePhase === 'running' && !physicsRunning;
  const runtime = offline ? '离线' : unbound ? '未绑定' : paused ? '已暂停'
    : scenePhase === 'stopping' ? '停止中' : phase[scenePhase] ?? phase.unknown;
  const physics = !available ? '未知' : paused ? '已暂停' : stepping ? '运行中' : '未运行';
  const controllers = running ? robots.flatMap(controllersFor) : [];
  const active = controllers.filter(({program}) => program?.phase === 'running').length;
  const openConsole = () => onNavigate('console');
  const runtimeIcon = failed ? CircleAlert : pending ? LoaderCircle : !available ? Unplug
    : paused ? CirclePause : running ? CirclePlay : CircleStop;

  return <Box component="footer" aria-label="场景状态栏" sx={{
    display: 'flex', alignItems: 'center', gap: .25, px: 1, overflowX: 'auto',
    height: 36, flexShrink: 0, borderTop: 1, borderColor: 'divider',
    bgcolor: 'background.paper', color: 'text.secondary',
    '& .MuiIconButton-root': {width: 32, height: 28, borderRadius: '8px', flexShrink: 0},
    '& .MuiIconButton-root.Mui-focusVisible': {outline: '2px solid', outlineColor: 'primary.main'},
  }}>
    {local ? <StatusButton label="离线项目" icon={Monitor}
      title="查看控制台" onClick={openConsole}/>
      : <StatusButton label={'连接状态：' + connection} icon={connected ? Wifi : WifiOff}
        color={connected ? 'success' : connected === false ? 'error' : 'inherit'}
        title="查看控制台" onClick={openConsole}/>}
    <StatusButton label={'场景状态：' + document}
      icon={working ? LoaderCircle : dirty ? Save : applied || browser ? FileCheck : FileClock}
      color={dirty || working ? 'warning' : applied ? 'success' : 'inherit'}
      title="打开场景选择" onClick={onOpenScenes}/>
    <Box sx={{flex: 1}}/>
    {running && simulation && <SimulationTime run={simulation} paused={paused}/>}
    {controllers.length > 0 && <Metric icon={Cpu} label="运行电控 / 已配置或手动启动的电控"
      value={active + '/' + controllers.length} hideBelow={260}/>}
    {robotStatus}
    <StatusButton label={'运行状态：' + runtime} icon={runtimeIcon}
      color={failed ? 'error' : pending || paused ? 'warning' : running ? 'success' : 'inherit'}
      title="查看控制台" onClick={openConsole}/>
    <StatusButton label={'物理步进：' + physics} icon={!available ? CircleHelp : stepping ? Activity : Pause}
      color={stepping ? 'success' : 'inherit'} title="查看场景视图" onClick={() => onNavigate('viewport')}/>
  </Box>;
}

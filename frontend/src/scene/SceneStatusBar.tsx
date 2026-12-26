import {useEffect, useState, type ReactNode} from 'react';
import {Box, Button, Tooltip, Typography, type ButtonProps} from '@mui/material';
import {
  Activity, CircleAlert, CirclePause, CirclePlay, FileCheck, FileClock,
  LoaderCircle, Monitor, Pause, Save, Wifi, WifiOff, type LucideIcon,
} from 'lucide-react';
import {phase} from '../api';
import {controllersFor, type RobotBinding} from '../robots/robot-issues';
import type {LiveView} from '../simulation/runtime';

type Reading = {run: LiveView; seconds: string; speed?: string; contacts: number};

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
  return <Tooltip title="仿真时间、实际运行倍率与当前接触点数">
    <Typography variant="caption" noWrap sx={{fontVariantNumeric: 'tabular-nums', mx: .5,
      '@container project (max-width: 630px)': {display: 'none'}}}>
      仿真 {reading.seconds} s{!paused && reading.speed && ' · ' + reading.speed}
      <Box component="span" sx={{'@container project (max-width: 800px)': {display: 'none'}}}>
        {' · 接触点 ' + reading.contacts}
      </Box>
    </Typography>
  </Tooltip>;
}

function StatusButton({title, label, caption, icon: Icon, color = 'inherit', onClick, compact = false}: {
  title: string; label: string; caption: string; icon: LucideIcon;
  color?: ButtonProps['color']; onClick: () => void; compact?: boolean;
}) {
  return <Tooltip title={label + ' · ' + title} describeChild>
    <Button aria-label={label} color={color} onClick={onClick} sx={{
      minWidth: 32, height: 28, px: .75, gap: .5, flexShrink: 0, borderRadius: '8px',
      whiteSpace: 'nowrap', fontSize: 12,
    }}>
      <Icon size={17}/>
      <Box component="span" sx={{'@container project (max-width: 510px)': {display: compact ? 'none' : 'inline'}}}>
        {caption}
      </Box>
    </Button>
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

  return <Box component="footer" aria-label="场景状态栏" sx={{
    display: 'flex', alignItems: 'center', gap: .25, px: 1, overflowX: 'auto',
    height: 36, flexShrink: 0, borderTop: 1, borderColor: 'divider',
    bgcolor: 'background.paper', color: 'text.secondary',
  }}>
    {local ? <StatusButton label="离线项目" caption="离线项目" icon={Monitor}
      title="查看控制台" onClick={openConsole} compact/>
      : <StatusButton label={'连接状态：' + connection} caption={connection} icon={connected ? Wifi : WifiOff}
        color={connected ? 'success' : connected === false ? 'error' : 'inherit'}
        title="查看控制台" onClick={openConsole} compact/>}
    <StatusButton label={'场景状态：' + document} caption={document}
      icon={working ? LoaderCircle : dirty ? Save : applied || browser ? FileCheck : FileClock}
      color={dirty || working ? 'warning' : applied ? 'success' : 'inherit'}
      title="打开场景选择" onClick={onOpenScenes} compact/>
    <Box sx={{flex: 1}}/>
    {running && simulation && <SimulationTime run={simulation} paused={paused}/>}
    {controllers.length > 0 && <Tooltip title="运行中的电控数 / 已配置或手动启动的电控数">
      <Typography variant="caption" noWrap sx={{fontVariantNumeric: 'tabular-nums', mx: .5,
        '@container project (max-width: 510px)': {display: 'none'}}}>
        电控 {active}/{controllers.length}
      </Typography>
    </Tooltip>}
    {robotStatus}
    <StatusButton label={'运行状态：' + runtime} caption={runtime}
      icon={failed ? CircleAlert : pending ? LoaderCircle : running && !paused ? CirclePlay : CirclePause}
      color={failed ? 'error' : pending || paused ? 'warning' : running ? 'success' : 'inherit'}
      title="查看控制台" onClick={openConsole}/>
    <StatusButton label={'物理步进：' + physics} caption={'物理 ' + physics}
      icon={stepping ? Activity : Pause} color={stepping ? 'success' : 'inherit'}
      title="查看场景视图" onClick={() => onNavigate('viewport')} compact/>
  </Box>;
}

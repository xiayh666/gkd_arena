import {useId} from 'react';
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack,
  Table, TableBody, TableCell, TableHead, TableRow, Typography,
} from '@mui/material';
import {phase, type Robot, type Status} from '../api';
import {robotIssues} from '../robots/robot-issues';
import type {RobotEntity} from '../scene/scene-objects';
import PropertySection from '../ui/PropertySection';

interface Props {
  scene: Status['scene'];
  robots: RobotEntity[];
  online: boolean;
  browser: boolean;
  bound: boolean;
  onClose: () => void;
}

const fields = {
  display:'grid', gridTemplateColumns:{xs:'1fr', sm:'minmax(0, 1.5fr) 1fr 1fr'},
  gap:1, m:0, overflowWrap:'anywhere',
} as const;
function Field({label, value, color}: {label:string; value:string; color?:string}) {
  return <Box>
    <Typography component="dt" variant="caption" color="text.secondary">{label}</Typography>
    <Typography component="dd" variant="body2" color={color} sx={{m:0, fontWeight:500}}>{value}</Typography>
  </Box>;
}

function phaseLabel(value:string) {
  return value === 'stopping' ? '停止中' : phase[value] ?? phase.unknown;
}

// Raw process errors can include launch arguments and local paths. Preserve
// the fault categories, restart policy and exit codes without the logs.
function faults(scene: Status['scene'], robot: Robot, configured: string[]) {
  const programs = robot.programs.map(program => ({
    ...program,
    error: program.error?.trim() && !['failed','backoff'].includes(program.phase) && program.last_exit_code == null
      ? '程序报告异常' : null,
    scheduling: program.scheduling?.degraded_reason?.trim() ? {degraded_reason:'未获得预期的调度策略'} : null,
  }));
  const failure = robot.failure?.trim() ? '机器人报告故障' : null;
  const runtime = {...robot, programs, failure};
  return robotIssues({...scene, robots:[runtime]}, true, undefined, [{runtime, programs:configured}])[0]?.details ?? [];
}

function RobotReport({robot, scene, browser, live}: {
  robot:RobotEntity; scene:Status['scene']; browser:boolean; live:boolean;
}) {
  // Only sceneObjects matches a draft instance to a runtime. A robot with
  // the same name in another scene is never a fallback.
  const match = live && robot.runtime && scene.robots.includes(robot.runtime)
    && (scene.phase !== 'failed' || robot.runtime.phase === 'failed') ? robot.runtime : undefined;
  const runtime = match && !['unknown','configured','stopping','stopped'].includes(match.phase) ? match : undefined;
  const failed = runtime?.phase === 'failed';
  const configured = new Set(robot.programs);
  const programs = new Map(runtime?.programs.map(program => [program.id, program]));
  const ids = Array.from(new Set([...configured, ...programs.keys()]));
  return <PropertySection title={robot.label}>
    {match ? <Box component="dl" sx={fields}>
      <Field label="机器人状态" value={phaseLabel(match.phase)} color={failed ? 'error.main' : undefined}/>
      <Field label="运行环境" value={!runtime || failed ? '—' : runtime.environment_running ? '运行中' : '未运行'}/>
      <Field label="设备" value={!runtime || failed ? '—' : runtime.devices_ready ? '已就绪' : '未就绪'}/>
    </Box> : live && scene.phase !== 'failed' &&
      <Typography variant="body2" color="text.secondary">未匹配到当前运行实例。</Typography>}
    {ids.length ? <Table size="small" aria-label={robot.label+' 的程序'} sx={{
      tableLayout:'fixed', '& th, & td':{px:1, py:.75, fontSize:13, overflowWrap:'anywhere'},
      '& thead th':{bgcolor:'action.hover', color:'text.secondary', fontWeight:500},
    }}>
      <TableHead><TableRow>
        <TableCell sx={{width:'34%'}}>程序</TableCell>
        <TableCell>随场景启动</TableCell>
        <TableCell>当前状态</TableCell>
        <TableCell align="right">重启次数</TableCell>
      </TableRow></TableHead>
      <TableBody>{ids.map(id => {
        const program = programs.get(id);
        const unavailable = !runtime || (failed && (!program || program.phase === 'running'));
        const status = unavailable ? '—' : program ? phaseLabel(program.phase)
          : browser && id === 'observer' ? '内置采集' : '未上报';
        return <TableRow key={id}>
          <TableCell component="th" scope="row">{id}</TableCell>
          <TableCell>{configured.has(id) ? '是' : '否'}</TableCell>
          <TableCell>{status}</TableCell>
          <TableCell align="right" sx={{fontVariantNumeric:'tabular-nums'}}>{program?.restart_count ?? '—'}</TableCell>
        </TableRow>;
      })}</TableBody>
    </Table> : <Typography variant="body2" color="text.secondary">未配置程序。</Typography>}
    {runtime && faults(scene, runtime, robot.programs).map((detail, i) =>
      <Typography key={i} color="error" variant="body2">{detail}</Typography>)}
  </PropertySection>;
}

export default function RunDiagnostics({scene, robots, online, browser, bound, onClose}:Props) {
  const title = useId();
  // A stopped or failed browser run has already released its binding.
  const unbound = !bound && !(browser && ['stopped','failed'].includes(scene.phase));
  const live = online && bound && ['running','software_running','starting','failed'].includes(scene.phase);
  const status = !online ? '离线' : unbound ? '未绑定' : phaseLabel(scene.phase);
  const physics = !online || unbound || scene.phase === 'unknown' ? '未知'
    : scene.phase !== 'running' ? '未运行' : scene.physics_running ? '步进中' : browser ? '已暂停' : '未运行';
  return <Dialog open onClose={onClose} aria-labelledby={title} maxWidth={false} slotProps={{paper:{sx:{
    width:660, height:478, m:2, maxWidth:'calc(100vw - 32px)', maxHeight:'calc(100dvh - 32px)',
    borderRadius:'12px', backgroundImage:'none',
  }}}}>
    <DialogTitle id={title} sx={{fontSize:18, fontWeight:600, py:1.75}}>运行诊断</DialogTitle>
    <DialogContent dividers sx={{minHeight:0, px:{xs:2,sm:3}, overflowWrap:'anywhere'}}>
      <Stack spacing={2}>
        <Box component="dl" sx={fields}>
          <Field label="当前场景" value={scene.id || '—'}/>
          <Field label="运行状态" value={status} color={online && !unbound && scene.phase === 'failed' ? 'error.main' : undefined}/>
          <Field label="物理步进" value={physics}/>
        </Box>
        {!robots.length && <Typography variant="body2" color="text.secondary">当前场景没有机器人。</Typography>}
        {robots.map(robot => <RobotReport key={robot.key} robot={robot} scene={scene} browser={browser} live={live}/>)}
      </Stack>
    </DialogContent>
    <DialogActions sx={{px:3, py:1.25}}>
      <Button onClick={onClose} sx={{minWidth:80, borderRadius:'8px'}}>关闭</Button>
    </DialogActions>
  </Dialog>;
}

import {Box, Checkbox, IconButton, Tooltip, Typography} from '@mui/material';
import {CircleAlert, CircleDot, CodeXml, Play, RotateCw, Square} from 'lucide-react';
import {phase, type Robot, type Status} from '../api';
import type {RobotEntity} from './scene-objects';
import {programIssue} from '../robots/robot-issues';
import type {SimResponse} from '../simulation/runtime';

export type RunActions = {
  scene: Status['scene'];
  disabled: boolean;
  online: boolean;
  response?: SimResponse;
  start?: () => void;
  stop?: () => void;
  checkRuntime: () => Promise<void>;
  operate: (path:string,label:string) => Promise<void>;
};

export function remoteBlocker(target: RobotEntity, run:RunActions) {
  const robot=target.runtime;
  if (!run.online) return '连接已断开，请先恢复连接。';
  if (!robot) return '请先启动仿真。';
  if (robot.failure || robot.phase==='failed') return robot.failure || '机器人发生故障，请查看底部机器人异常。';
  if (run.scene.phase!=='running') return '启动场景并等待设备就绪后即可解锁。';
  if (run.response && !run.scene.physics_running) return '浏览器仿真已暂停。';
  if (run.response && !robot.programs.some(p=>p.phase==='running' && p.id===(robot.definition_id==='infantry'?'roboctrl':'heavyctrl')))
    return '请在属性面板启动 '+(robot.definition_id==='infantry'?'roboctrl':'heavyctrl')+' 程序。';
  if (!robot.environment_running || !robot.devices_ready) return '正在等待运行环境和设备就绪。';
  if (!target.endpoint) return '运行实例与接收器资料未匹配，请刷新项目。';
  return null;
}

const actions = {
  start:{label:'启动', Icon:Play}, stop:{label:'停止', Icon:Square}, restart:{label:'重启', Icon:RotateCw},
};

export function ProgramControls({robot, run, definitions, enabled, onChange, disabled}: {
  robot?: Robot;
  run: RunActions;
  definitions: string[];
  enabled: string[] | null;
  onChange: (program:string, enabled:boolean) => void;
  disabled: boolean;
}) {
  const available = run.online && robot?.environment_running && ['running','software_running'].includes(run.scene.phase);
  const blocked = !run.online ? '连接已断开' : !available ? '运行环境尚未就绪'
    : run.response && !run.scene.physics_running ? '仿真已暂停' : run.disabled ? '暂时无法操作' : undefined;
  const programs = new Map(robot?.programs.map(program => [program.id, program]));
  const ids = new Set([...definitions, ...programs.keys()]);
  if (!ids.size) return <Typography variant="caption" color="text.secondary">未配置程序</Typography>;
  return <Box component="ul" aria-label="程序列表" sx={{m:0, p:0, listStyle:'none'}}>
    {Array.from(ids, id => {
      const program = programs.get(id);
      const running = !!program && ['running','starting','backoff'].includes(program.phase);
      const issue = program && run.online && !['unknown','configured','stopped','stopping'].includes(run.scene.phase)
        ? programIssue(program) : undefined;
      const state = issue || (program && available ? phase[program.phase] ?? '未知' : undefined);
      const statusColor = issue ? 'error.main' : program?.phase === 'running' ? 'success.main' : 'text.secondary';
      const selectable = enabled !== null && definitions.includes(id);
      const buttons = running ? ['stop','restart'] as const : ['start','restart'] as const;
      return <Box component="li" key={id} sx={{'& + li':{borderTop:1, borderColor:'divider'}}}>
        <Box sx={{display:'flex', alignItems:'center', minHeight:34, flexWrap:'wrap', py:.25}}>
          <Box component={selectable ? 'label' : 'div'} sx={{display:'flex', gap:.75, alignItems:'center',
            flex:'1 1 80px', minWidth:0, cursor:selectable && !disabled ? 'pointer' : undefined}}>
            {selectable ? <Checkbox size="small" sx={{p:.25, ml:-.25}} checked={enabled.includes(id)}
              disabled={disabled} onChange={(_, checked) => onChange(id, checked)}/>
              : <Box component="span" sx={{display:'flex', color:'text.secondary'}}><CodeXml size={16} aria-hidden/></Box>}
            <Typography component="span" sx={{fontSize:13, overflowWrap:'anywhere'}}>{id}</Typography>
          </Box>
          {robot && program && <Box role="group" aria-label={id + ' 运行控制'}
            sx={{display:'flex', ml:'auto', alignItems:'center', gap:.25}}>
            {state && <Tooltip title={state} describeChild>
              <Box component="span" role="img" aria-label={id+' · '+state} sx={{color:statusColor, display:'flex', mr:.5}}>
                {issue ? <CircleAlert size={15}/> : <CircleDot size={13}/>}
              </Box>
            </Tooltip>}
            {buttons.map(action => {
              const {label, Icon} = actions[action];
              const name = robot.instance_id + ' 的 ' + id + ' 程序 ' + label;
              const hint = blocked ?? (action === 'restart' && !running ? '启动后可重启' : undefined);
              return <Tooltip key={action} title={hint ?? label+' '+id} describeChild>
                <span><IconButton size="small" aria-label={name} disabled={!!hint}
                  sx={{width:28, height:28, borderRadius:'6px', color:action === 'stop' ? 'error.main'
                    : action === 'start' ? 'primary.main' : 'text.secondary'}}
                  onClick={() => void run.operate('robots/'+encodeURIComponent(robot.instance_id)+'/programs/'
                    + encodeURIComponent(id)+'/'+action, name)}>
                  <Icon aria-hidden size={15} fill={action === 'restart' ? 'none' : 'currentColor'} strokeWidth={1.8}/>
                </IconButton></span>
              </Tooltip>;
            })}
          </Box>}
        </Box>
        {issue && <Typography variant="caption" color="error" sx={{display:'block', pb:.5,
          overflowWrap:'anywhere', lineHeight:1.45}}>{issue}</Typography>}
      </Box>;
    })}
  </Box>;
}

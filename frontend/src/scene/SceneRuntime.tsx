import {Box, Checkbox, FormControlLabel, IconButton, Stack, Tooltip, Typography} from '@mui/material';
import {Play, RotateCw, Square} from 'lucide-react';
import type {Robot, Status} from '../api';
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

const actions = [
  {id:'start', label:'启动', Icon:Play}, {id:'stop', label:'停止', Icon:Square},
  {id:'restart',label:'重启',Icon:RotateCw},
] as const;

export function ProgramControls({robot, run, definitions, enabled, onChange, disabled}: {
  robot?: Robot;
  run: RunActions;
  definitions: string[];
  enabled: string[] | null;
  onChange: (next: string[]) => void;
  disabled: boolean;
}) {
  const available = !run.disabled && run.online && robot?.environment_running && ['running','software_running'].includes(run.scene.phase);
  const programs = new Map(robot?.programs.map(program => [program.id, program]));
  const ids = new Set([...(enabled === null ? [] : definitions), ...programs.keys()]);
  return <Stack spacing={.5}>
    {Array.from(ids, id => {
      const program = programs.get(id);
      const running = program && ['running','starting','backoff'].includes(program.phase);
      const issue = program && run.online && !['configured','stopped','stopping'].includes(run.scene.phase)
        ? programIssue(program) : undefined;
      return <Box key={id}>
        <Stack direction="row" sx={{alignItems:'center', gap:.5, flexWrap:'wrap'}}>
          {enabled !== null && definitions.includes(id) ?
            <FormControlLabel sx={{flex:1, mr:0, overflowWrap:'anywhere'}} label={id} control={
              <Checkbox checked={enabled.includes(id)} disabled={disabled} onChange={(_, checked) =>
                onChange(checked ? [...enabled, id] : enabled.filter(name => name !== id))}/>
            }/> :
            <Typography variant="body2" sx={{flex:1, overflowWrap:'anywhere'}}>{id}</Typography>}
          {robot && program && <Stack direction="row" sx={{gap:.25}}>
            {actions.map(({id:action, label, Icon}) => {
              const name = robot.instance_id + ' 的 ' + id + ' 程序 ' + label;
              const blocked = !available || (action === 'start' ? running : !running);
              return <Tooltip key={action} title={!available ? '运行环境尚未就绪' : label+' '+id}>
                <span><IconButton size="small" aria-label={name} disabled={blocked}
                  color={action==='start'?'primary':'default'} onClick={() => void run.operate(
                    'robots/'+encodeURIComponent(robot.instance_id)+'/programs/'+encodeURIComponent(id)+'/'+action, name)}>
                  <Icon size={16}/>
                </IconButton></span>
              </Tooltip>;
            })}
          </Stack>}
        </Stack>
        {issue && <Typography variant="body2" color="error" sx={{overflowWrap:'anywhere'}}>{issue}</Typography>}
      </Box>;
    })}
  </Stack>;
}

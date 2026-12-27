import type {Program, Robot, Status} from '../api';

export type RobotIssue = {
  key: string;
  name: string;
  details: string[];
  action?: {label: string; run: () => void};
};

export function programIssue(program: Program): string | undefined {
  const error = program.error?.trim();
  switch (program.phase) {
    case 'failed':
      return error || '运行失败';
    case 'backoff':
      return error ? '等待重启 · ' + error : '异常退出，等待重启';
    case 'exited':
      if (program.last_exit_code === 0) return;
      return error || (program.last_exit_code != null ? '退出码 ' + program.last_exit_code : undefined);
    case 'stopped':
    case 'starting':
    case 'configured':
      return;
    default: {
      const degraded = program.scheduling?.degraded_reason?.trim();
      return error || (degraded ? '调度降级 · ' + degraded : undefined);
    }
  }
}

export type RobotBinding = {runtime?: Robot; programs: readonly string[]};

// Browser snapshots include a stopped controller even for a robot configured
// without one. Count only controllers selected for startup or started manually.
export function controllersFor({runtime, programs}: RobotBinding) {
  if (!runtime) return [];
  const ids = new Set(programs);
  for (const program of runtime.programs) if (program.phase === 'running') ids.add(program.id);
  return [...ids].filter(id => id === 'heavyctrl' || id === 'roboctrl')
    .map(id => ({id, program: runtime.programs.find(program => program.id === id)}));
}

export function robotIssues(
  scene: Status['scene'], online: boolean,
  locate?: (robot: Robot, programs: boolean) => RobotIssue['action'],
  bindings: readonly RobotBinding[] = [],
): RobotIssue[] {
  // The runtime retains previous failure messages after a deliberate stop.
  // Only the current live snapshot can tell us which robots need attention.
  if (!online || ['unknown', 'configured', 'stopped', 'stopping'].includes(scene.phase)) return [];
  const expected = scene.phase === 'running' || scene.phase === 'software_running';
  return scene.robots.flatMap(robot => {
    const details: string[] = [];
    const failure = robot.failure?.trim();
    if (failure) details.push(failure);
    else if (robot.phase === 'failed') details.push('机器人运行失败');
    else if (expected && robot.phase !== 'starting') {
      if (!robot.environment_running) details.push('运行环境已中断');
      else if (scene.phase === 'running' && robot.phase === 'running' && !robot.devices_ready)
        details.push('设备反馈中断');
    }

    let programs = false;
    for (const program of robot.programs) {
      const reason = programIssue(program);
      if (!reason) continue;
      programs = true;
      if (reason !== failure) details.push(program.id + ' · ' + reason);
    }
    if (expected && robot.phase === 'running' && robot.environment_running) {
      const binding = bindings.find(item => item.runtime === robot);
      if (binding) for (const {id, program} of controllersFor(binding)) {
        if (program && (!['stopped', 'exited', 'configured'].includes(program.phase) || programIssue(program))) continue;
        programs = true;
        details.push(id + (program ? ' · 电控未运行' : ' · 电控未上报状态'));
      }
    }
    if (!details.length) return [];
    const name = robot.instance_id;
    return [{key: 'sim:' + name, name, details, action: locate?.(robot, programs)}];
  });
}

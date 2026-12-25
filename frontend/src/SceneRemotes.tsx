import {operatorControls} from './robot-definition';
import {Stack, Typography} from '@mui/material';
import type {Catalog, Status} from './api';
import RobotControl from './RobotControl';

// 操控对象来自运行环境；编辑器中恢复的草稿不改变正在操控的机器人。
export default function SceneRemotes({scene, catalog, disabled}: {
  scene: Status['scene']; catalog: Catalog | null; disabled: boolean;
}) {
  const robots = scene.robots.flatMap(robot => {
    const definition = catalog?.robots.find(item => item.instance_id === robot.instance_id);
    if(!definition)return [];
    const controls=operatorControls(definition);
    return definition.remotes.map(remote => ({robot, remote, controls}));
  });
  return <Stack spacing={2}>
    {!catalog ? <Typography variant="body2">正在读取遥控器配置…</Typography>
      : !robots.length && <Typography variant="body2">当前运行场景没有配置遥控器。</Typography>}
    {robots.map(({robot, remote, controls}) => <Stack key={robot.instance_id + ':' + remote.name} spacing={1}>
      <Typography variant="subtitle2">{robot.instance_id}</Typography>
      <RobotControl robot={robot.instance_id} receiver={remote.name} {...controls}
        enabled={!disabled && scene.phase === 'running' && robot.devices_ready && !robot.failure}
        unavailableReason={robot.failure ? '机器人故障：' + robot.failure + '。请停止场景后重新启动。'
          : scene.phase !== 'running' ? '请先启动场景，等待物理设备就绪。'
          : '物理设备尚未就绪，暂时无法接管。'}/>
    </Stack>)}
  </Stack>;
}

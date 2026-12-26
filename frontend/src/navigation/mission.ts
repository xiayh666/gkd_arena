import {fromPromise, withDeadline} from '../core/tasks';
import type {SimResponse} from '../simulation/runtime';
import type {MppiConfig} from './navigation-tuning';

type Mission = {
  runtime_generation: string;
  generation: number[];
  source_epoch: number;
  resets: number;
  enabled: boolean;
  route: [number, number][];
  config: MppiConfig;
  controller?: string;
  expected_mission_id?: string;
  expected_config_revision?: number;
};

export function submitMission(transport: SimResponse, robot: string, body: Mission) {
  const tuning = body.expected_mission_id !== undefined;
  const request = fromPromise(async signal => {
    const response = await transport('/api/v1/robots/' + encodeURIComponent(robot) + '/navigation/mission', {
      method: 'POST', headers: {'Content-Type':'application/json'}, signal, body: JSON.stringify(body),
    });
    const reply = await response.json();
    if (!response.ok) throw Error(reply.message || (tuning ? '参数更新失败' : '规划任务被拒绝'));
    return {id: reply.id as string, config_revision: Number(reply.config_revision ?? 0)};
  });
  return withDeadline(request, tuning ? 5000 : 20000);
}

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {contract} from '../core/contract';
import {fromPromise, withDeadline} from '../core/tasks';
import type {SimResponse} from '../simulation/runtime';
import type {MppiConfig} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';

const receipt = contract(S.Struct({
  id: S.NonEmptyString,
  config_revision: S.optional(S.Int.check(S.isGreaterThanOrEqualTo(0))),
}), '导航任务回执无效');

export interface MissionReceipt {id: string; config_revision: number}
export interface StopReceipt {enabled:false}
const stopped = S.is(S.Struct({enabled:S.Literal(false)}));
export class MissionRejected extends Data.TaggedError('MissionRejected')<{message: string; status?: number}> {}

interface Mission {
  enabled: boolean;
  route: [number, number][];
  config: MppiConfig;
  controller?: string;
  expected_mission_id?: string;
  expected_config_revision?: number;
}

export function missionIdentity(value: NavigationResult | null) {
  const snapshot = value?.snapshot;
  return JSON.stringify([value?.available, value?.runtime_generation, value?.robot_scale ?? 1, snapshot?.generation, snapshot?.source_epoch, snapshot?.resets]);
}

export function missionClient(send: SimResponse, robot: string) {
  const path = '/api/v1/robots/' + encodeURIComponent(robot) + '/navigation/mission';
  return Effect.fn('Navigation.mission')(function*(value: NavigationResult | null, mission: Mission) {
    const sample = value?.available && value.snapshot;
    if (!sample || !sample.generation || !value?.runtime_generation)
      return yield* Effect.fail(new MissionRejected({message:'定位会话不可用，请等待最新反馈。'}));
    const tuning = mission.expected_mission_id !== undefined;
    const body = {
      runtime_generation: value.runtime_generation, generation: sample.generation,
      source_epoch: sample.source_epoch ?? 0, resets: sample.resets ?? 0, ...mission,
    };
    const request = fromPromise(async signal => {
      const response = await send(path, {
        method:'POST', headers:{'Content-Type':'application/json'}, signal, body:JSON.stringify(body),
      });
      const data: unknown = await response.json();
      return {response, data};
    });
    const {response, data} = yield* withDeadline(request, tuning ? 5000 : 20000);
    if (!response.ok) return yield* Effect.fail(new MissionRejected({
      status: response.status, message: S.is(S.Struct({message: S.NonEmptyString}))(data)
        ? data.message : tuning ? '参数更新失败' : '规划任务被拒绝',
    }));
    // A stopped browser mission has already released its ID.
    if (!mission.enabled && stopped(data)) {
      const result: StopReceipt = {enabled:false};
      return result;
    }
    const result = yield* receipt(data);
    if (tuning && (result.id !== mission.expected_mission_id ||
        result.config_revision === undefined || result.config_revision <= (mission.expected_config_revision ?? -1)))
      return yield* Effect.fail(new MissionRejected({message:'规划器回执与任务或参数版本不一致，请读取运行参数。'}));
    const confirmed: MissionReceipt = {id: result.id, config_revision: result.config_revision ?? 0};
    return confirmed;
  });
}
export type MissionClient = ReturnType<typeof missionClient>;

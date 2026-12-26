import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {list} from '../core/contract';
import {feedback} from '../core/sampling';
import type {SimResponse} from '../simulation/runtime';
import {encoderVelocity} from './heavy-limits';

export const axes = ['base','shoulder','elbow','wrist'];
const number = S.Finite;
const four = list(number).check(S.makeFilter<number[]>(values => values.length === 4));
const magnet = S.Struct({enabled:S.Boolean, nm:number});
const calibration = S.Struct({
  message:S.optional(S.String), rows:list(list(number)), enabled:S.optional(S.Boolean),
  adrcStatus:S.optional(S.String), phase:S.optional(S.String), bandwidth:S.optional(number),
  wristDamping:S.optional(S.Boolean), wristKd:S.optional(number), homeEnablesAdrc:S.optional(S.Boolean),
  friction:S.optional(S.Record(S.String, magnet)),
  ripple:S.optional(S.Record(S.String, S.Struct({...magnet.fields, weight:S.optional(number),
    brake:S.optional(S.NullOr(S.Struct({enabled:S.Boolean, std:number}))),
  }))),
  damping:S.optional(S.Record(S.String, S.Struct({
    enabled:S.Boolean, kd:number,
    last:S.optional(S.NullOr(S.Struct({speed:number, kd:number, std:number, flatMs:S.optional(number)}))),
  }))),
  adrc:S.optional(S.Record(S.String, list(number))),
});
export type Calibration = typeof calibration.Type;

const bench = feedback(S.Struct({
  joints:four, message:S.optional(S.String),
  speed:number, maxSpeed:number, acceleration:number, minAcceleration:number, maxAcceleration:number,
  velocities:S.NullOr(four), calibration:S.optional(S.NullOr(calibration)),
}), '台架反馈无效');
const measured = S.is(S.Struct({
  axes:list(S.Struct({
    name:S.String, min_rad:number, max_rad:number, plan_min_rad:number, plan_max_rad:number,
    encoder_scale:number, encoder_offset_rad:number, soft_limits_rad:S.optional(list(number)),
  })).check(S.makeFilter(values => values.length === 4)),
  raw:four, shifts:four,
}));
const joints = feedback(S.Record(S.String, S.Unknown), '关节反馈不可用');
const path = (robot: string) => '/api/v1/robots/' + encodeURIComponent(robot) + '/arm-positions';
const angles = (data: Record<string, unknown>, side: string, suffix = '') => {
  const values = axes.map(joint => data['arm_' + side + '_' + joint + suffix]);
  return values.every((v): v is number => typeof v === 'number' && Number.isFinite(v)) ? values : null;
};
const missing = () => Effect.fail(Error('关节反馈不完整'));

export const armFeedback = (response: SimResponse, robot: string, side: number) =>
  Effect.flatMap(joints(signal => response(path(robot), {signal})), data => {
    const q = angles(data, side ? 'right' : 'left');
    return q ? Effect.succeed(q) : missing();
  });

export const teachingFeedback = Effect.fn('Teaching.feedback')(function*(response: SimResponse, robot: string, real: boolean) {
  if (real) {
    const data = yield* bench(signal => fetch('/state', {signal}));
    return {q:[data.joints, [0, 0, 0, 0]], both:false, bench:data,
      measured:measured(data) ? data : undefined, velocity:null};
  }
  const data = yield* joints(signal => response(path(robot), {signal}));
  const left = angles(data, 'left'), right = angles(data, 'right');
  if (!left || !right) return yield* missing();
  const v = angles(data, 'left', '_velocity_rad_s');
  return {q:[left, right], both:data.both_attached === true,
    bench:undefined, measured:undefined, velocity:v && encoderVelocity(v)};
});

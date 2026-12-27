import * as Option from 'effect/Option';
import * as S from 'effect/Schema';

export const jointStep = Math.PI / 660;
export const feedbackLifetime = 200;
export const ticketLifetime = 100;
export const pulseInterval = 30;
const integer = S.Int.check(S.isGreaterThan(0));
const secret = S.String.check(S.isPattern(/^[a-f0-9]{64}$/));
const interval = S.mutable(S.Tuple([S.Finite, S.Finite]));
const four = S.mutable(S.Tuple([S.Finite, S.Finite, S.Finite, S.Finite]));
const snapshot = S.Struct({
  protocol:S.Literal('heavy-left-v1'),
  run:S.String.check(S.isPattern(/^[a-f0-9]{32}$/)),
  phase:S.Literals(['waiting','reserved','starting','active','recovering','stopping','disabled','unconfirmed']),
  limits:S.mutable(S.Tuple([interval, interval, interval, interval])),
  joints:S.NullOr(four), velocities:S.NullOr(four),
  ageMs:S.NullOr(S.Int.check(S.isGreaterThanOrEqualTo(0))),
  message:S.String.check(S.isBetweenCodePoints(0,160)),
});
export type HeavySnapshot = typeof snapshot.Type;
export type JointVector = typeof four.Type;
const decode = S.decodeUnknownOption(S.Struct({
  type:S.Literal('bench'), id:integer,
  state:S.Literals(['ok','unavailable','busy','expired','rejected']),
  snapshot:S.optionalKey(snapshot), ticket:S.optionalKey(secret), lease:S.optionalKey(secret),
  confirmation:S.optionalKey(S.String.check(S.isPattern(/^[a-f0-9]{6}$/))),
}), {onExcessProperty:'error'});
export type BenchReply = Option.Option.Value<ReturnType<typeof decode>>;

const request = S.Struct({
  type:S.Literal('bench'), id:integer, ticket:S.optionalKey(secret),
  request:S.Union([
    S.Struct({action:S.Literal('state')}),
    S.Struct({action:S.Literal('claim')}),
    S.Struct({action:S.Literal('release'), lease:secret}),
    S.Struct({action:S.Literal('send'), lease:secret, sequence:integer,
      values:S.Array(S.Int.check(S.isBetween({minimum:-660, maximum:660}))).check(S.isBetweenLength(13,13))}),
  ]),
});
export type BenchMessage = typeof request.Type;
export type BenchAction = BenchMessage['request'];
const parseRequest = S.decodeUnknownOption(request, {onExcessProperty:'error'});
const channel = (angle: number) => Math.round(angle / jointStep);
const onGrid = (angle: number) => Math.abs(angle - channel(angle) * jointStep) <= 1e-12;

export function decodeBenchReply(input: unknown): BenchReply | undefined {
  const reply = Option.getOrUndefined(decode(input));
  if (!reply || !Number.isSafeInteger(reply.id)) return;
  if (reply.state !== 'ok' && (reply.ticket || reply.lease)) return;
  const s = reply.snapshot;
  if (!!reply.confirmation !== !!reply.lease || (reply.lease && s?.phase !== 'reserved')) return;
  if (!s) return reply.state === 'ok' ? undefined : reply;
  if (s.limits.some(([lo, hi]) => lo < -Math.PI || hi > Math.PI || !onGrid(lo) || !onGrid(hi)
      || channel(lo) >= channel(hi))) return;
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffd]|[0-9a-f]{64}/i.test(s.message)) return;
  if ((s.joints === null) !== (s.velocities === null)) return;
  if (s.ageMs !== null && !Number.isSafeInteger(s.ageMs)) return;
  if (s.joints && (s.ageMs === null || s.ageMs >= feedbackLifetime ||
      !['starting','active','recovering'].includes(s.phase))) return;
  return reply;
}

// Validate the final shape at the WSS boundary too. This channel cannot
// carry other remote frames, even from a caller bypassing the view.
export function validBenchMessage(input: unknown) {
  const message = Option.getOrUndefined(parseRequest(input));
  if (!message || !Number.isSafeInteger(message.id)) return false;
  const body = message.request;
  if ((body.action === 'claim' || body.action === 'send') !== !!message.ticket) return false;
  if (body.action !== 'send') return true;
  if (!Number.isSafeInteger(body.sequence)) return false;
  const v = body.values;
  if ([2,3,7,9,10,11].some(i => v[i] !== 0) || v[5] !== 2 || v[6] !== 2) return false;
  return v[12] === 12 || (v[12] === 0 && [0,1,4,8].every(i => v[i] === 0));
}

export function quantizeTarget(joints: readonly number[], limits: HeavySnapshot['limits']): JointVector | undefined {
  if (!Array.isArray(joints) || joints.length !== 4) return;
  const result: JointVector = [0,0,0,0];
  for (let i = 0; i < 4; i++) {
    const angle = joints[i], [lo, hi] = limits[i];
    if (!Number.isFinite(angle) || angle < lo || angle > hi) return;
    const value = channel(angle);
    if (value * jointStep < lo || value * jointStep > hi || Math.abs(value) > 660) return;
    result[i] = value * jointStep;
  }
  return result;
}

// Feedback remains unmodified in snapshots. Match a raw encoder reading
// to the nearest allowed channel only for comparison with a preview.
export function quantizeFeedback(joints: readonly number[], limits: HeavySnapshot['limits']): JointVector | undefined {
  if (!Array.isArray(joints) || joints.length !== 4) return;
  const compared: JointVector = [0,0,0,0];
  for (let i = 0; i < 4; i++) {
    const angle = joints[i], [lo, hi] = limits[i];
    const nearest = Math.max(channel(lo), Math.min(channel(hi), channel(angle))) * jointStep;
    if (!Number.isFinite(angle) || Math.abs(angle - nearest) > jointStep + 1e-12) return;
    compared[i] = nearest;
  }
  return compared;
}

export function benchValues(target?: JointVector) {
  const [base, shoulder, elbow, wrist] = target ? target.map(channel) : [0,0,0,0];
  return [base,shoulder,0,0,elbow,2,2,0,wrist,0,0,0,target ? 12 : 0];
}

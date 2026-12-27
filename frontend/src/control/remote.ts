import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import {subscribe} from '../core/lifetime';
import {feedback} from '../core/sampling';
import type {SimResponse} from '../simulation/runtime';
import {remoteLease} from './lease';

const magnets = feedback(S.Record(S.String, S.Struct({
  powered:S.Boolean, aligned:S.Boolean, attached:S.Boolean,
})), '电磁铁反馈不可用');
export const magnetFeedback = (response: SimResponse, robot: string) =>
  magnets(signal => response('/api/v1/robots/' + encodeURIComponent(robot) + '/electromagnets', {signal}));

type Request = {action:'claim'} | {action:'release'; lease:string}
  | {action:'send'; lease:string; sequence:number; values:number[]};
type Reply = {lease?:string; armed?:boolean; initializing?:boolean; dropped?:boolean};
type Send = (body: Request) => Promise<Reply>;

export class RemoteRejected extends Data.TaggedError('RemoteRejected')<{
  readonly reason: 'obsolete' | 'busy' | 'expired' | 'rejected';
  readonly message: string;
}> {}

// Older receivers expose a single remote_rejected code. Translate their
// messages here so that the lease and frame loop use one failure policy.
export function remoteClient(response: SimResponse, robot: string, receiver: string): Send {
  const path = '/api/v1/robots/' + encodeURIComponent(robot) + '/remotes/' + encodeURIComponent(receiver);
  return async body => {
    const reply = await response(path, {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body), keepalive:true, signal:AbortSignal.timeout(1000)});
    const result = await reply.json();
    if (reply.ok) return result;
    const message = typeof result?.message === 'string' ? result.message : '遥控输入被拒绝';
    const reason = message === 'remote sequence must increase' ? 'obsolete'
      : message === 'runtime is busy' ? 'busy'
      : /timeout|timed out|超时|lease expired or revoked/i.test(message) ? 'expired' : 'rejected';
    throw new RemoteRejected({reason, message});
  };
}

export const timedOut = (error: unknown) => error instanceof RemoteRejected ? error.reason === 'expired'
  : error instanceof Error && (error.name === 'TimeoutError' || /timeout|timed out|超时|lease expired or revoked/i.test(error.message));

export interface RemoteState {armStart: number; armEnd: number; initializing?: boolean}
interface RemoteEvents {
  ready(state: RemoteState): void;
  sample(now: number, state: RemoteState): number[];
  gesture(state: 'centering' | 'sent'): void;
  failed(message?: string): void;
}

// Keep sampling on the native timer. The enclosing scope ends sampling
// before releasing the lease, including on blur or document replacement.
export const remoteSession = Effect.fn('Control.remoteSession')(function*(
  send: Send, events: RemoteEvents, beforeClaim?: () => Promise<void>,
) {
  const lease = yield* remoteLease(send, beforeClaim);
  const state: RemoteState = {armStart:0, armEnd:0};
  yield* subscribe(() => {
    let alive = true, sequence = 0, inFlight = 0, lastAck = performance.now();
    let timer: number;
    const tick = async () => {
      if (!alive) return;
      const now = performance.now();
      if (now - lastAck >= 300) return events.failed();
      timer = window.setTimeout(() => void tick(), 20);
      if (inFlight >= 3) return;
      const values = events.sample(now, state);
      const sent = ++sequence;
      inFlight++;
      try {
        const reply = await send({action:'send', lease, sequence:sent, values});
        if (!alive || reply.dropped) return;
        if (state.armEnd && now >= state.armEnd) {
          state.initializing = reply.initializing;
          if (reply.armed !== false) events.gesture(reply.initializing ? 'centering' : 'sent');
          else if (now - state.armEnd > 250) return events.failed();
        }
        lastAck = Math.max(lastAck, now);
      } catch (error) {
        if (!alive) return;
        if (error instanceof RemoteRejected &&
            (error.reason === 'busy' || (error.reason === 'obsolete' && sent < sequence))) return;
        if (error instanceof Error && error.name === 'TimeoutError') return;
        if (timedOut(error)) return events.failed();
        events.failed((error instanceof Error && error.message) || '遥控连接已断开');
      } finally {
        inFlight--;
      }
    };
    events.ready(state);
    timer = window.setTimeout(() => void tick(), 0);
    return () => { alive = false; window.clearTimeout(timer); };
  });
  yield* Effect.never;
});

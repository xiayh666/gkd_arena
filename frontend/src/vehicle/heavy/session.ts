import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {remoteLease} from '../../control/lease';
import {listen, subscribe} from '../../core/lifetime';
import {fromPromise, withDeadline} from '../../core/tasks';
import type {AgentLink} from '../agent';
import {benchChannel, type BenchClock, type Receipt} from './channel';
import {
  benchValues, feedbackLifetime, pulseInterval, quantizeFeedback, quantizeTarget, ticketLifetime,
  type HeavySnapshot, type JointVector,
} from './protocol';

export interface HeavyHost extends BenchClock {
  readonly link: AgentLink;
  readonly events: EventTarget;
  readonly page: EventTarget;
  foreground(): boolean;
}
export interface HeavyState {
  readonly phase: 'idle' | 'checking' | 'checked' | 'claiming' | 'leased' | 'releasing' | 'closed';
  readonly snapshot?: HeavySnapshot;
  readonly confirmation?: string;
  readonly error?: string;
}
export const idleHeavy: HeavyState = {phase:'idle'};
const revoked = '页面已离开前台，连接已撤销。';
const changed = '台架运行批次或关节限位已变化，请重新检查。';
const stale = '台架授权或关节反馈已过期。';
const unconfirmed = '未确认四轴失能，请在现场核对。';
const hideReadings = (s?: HeavySnapshot) => s && {...s, joints:null, velocities:null, ageMs:null};

function login(link: AgentLink) {
  return Effect.scoped(Effect.gen(function*() {
    const ready = yield* Deferred.make<void, Error>();
    yield* subscribe(() => link.subscribe(() => {
      const status = link.snapshot();
      if (status.phase === 'connected') Deferred.doneUnsafe(ready, status.heavyLeft
        ? Effect.void : Effect.fail(Error('此 NUC 未开放左臂台架通道。')));
      if (status.phase === 'offline') Deferred.doneUnsafe(ready, Effect.fail(Error('台架连接已断开。')));
    }));
    yield* link.connect('heavy');
    yield* Deferred.await(ready);
  }));
}

// A single explicit check owns the connection through final verification.
// All credentials stay in this scope. A later check always starts from zero.
function operation(host: HeavyHost, publish: (state: HeavyState) => void) {
  const admission = Deferred.makeUnsafe<void>();
  const channel = benchChannel(host.link, host, reason => stop(reason));
  let state: HeavyState = {phase:'checking'};
  let interrupt: (() => void) | undefined;
  let cancelTimer: (() => void) | undefined;
  let cancelled = false, verify = false, pending = false;
  let releasing = false, releasedWaiting = false;
  let cancelVerification: (() => void) | undefined;
  let baseline: HeavySnapshot | undefined;
  let lease: string | undefined, sequence = 0;
  let expires = 0, phaseEnd = 0;
  let failure: string | undefined;

  function update(next: HeavyState) { state = next; publish(state); }
  function stop(reason?: string, confirm = false) {
    if (cancelled) {
      if (!confirm && verify) {
        verify = false;
        cancelVerification?.();
        if (releasing) channel.close();
      }
      return;
    }
    cancelled = true;
    verify = confirm && host.foreground();
    failure = reason;
    cancelTimer?.();
    update({phase:'releasing', snapshot:hideReadings(state.snapshot), error:reason});
    interrupt?.();
  }
  function current(snapshot: HeavySnapshot, rotated = false) {
    const expected = baseline;
    return expected && (snapshot.run !== expected.run) === rotated && snapshot.limits.every(([lo, hi], i) =>
      expected.limits[i][0] === lo && expected.limits[i][1] === hi);
  }
  function allowed() {
    if (cancelled || !host.foreground()) throw Error(revoked);
  }
  function claim(run: string) {
    if (!cancelled && state.phase === 'checked' && state.snapshot?.run === run && host.foreground()) {
      update({...state, phase:'claiming'});
      Deferred.doneUnsafe(admission, Effect.void);
    }
  }

  function acknowledge({snapshot, sentAt, confirmation}: Receipt) {
    if (cancelled) return;
    if (!host.foreground()) return stop(revoked);
    if (!current(snapshot)) return stop(changed);
    const previous = state.snapshot?.phase;
    const phase = snapshot.phase;
    if (phase === 'reserved' && (previous === 'waiting' || previous === 'reserved')) {
      if (previous !== phase) phaseEnd = sentAt + 60_000;
    } else if (phase === 'starting' && (previous === 'reserved' || previous === 'starting')) {
      if (previous !== phase) phaseEnd = sentAt + 5_000;
    } else if ((phase === 'active' || phase === 'recovering') && previous !== 'waiting') {
      if (!snapshot.joints || !snapshot.velocities || snapshot.ageMs === null) return stop(stale);
      phaseEnd = sentAt + feedbackLifetime - snapshot.ageMs;
    } else return stop('台架已停止或运行阶段异常。');

    expires = Math.min(phaseEnd, sentAt + ticketLifetime);
    const now = host.now();
    if (now >= expires) return stop(stale);
    pending = false;
    cancelTimer = host.schedule(() => transmit(), Math.min(expires - now, Math.max(0, sentAt + pulseInterval - now)));
    update({phase:'leased', snapshot, error:state.error,
      confirmation:phase === 'reserved' ? confirmation ?? state.confirmation : undefined});
  }

  function transmit(target?: JointVector) {
    if (cancelled || !lease || pending) return false;
    if (!host.foreground() || host.now() >= expires) {
      stop(host.foreground() ? stale : revoked);
      return false;
    }
    pending = true;
    cancelTimer?.();
    const response = channel.exchange({action:'send', lease, sequence:++sequence, values:benchValues(target)}, phaseEnd);
    if (target && !cancelled) update({...state, error:undefined});
    void response.then(acknowledge, (error: Error) => { if (!cancelled) stop(error.message); });
    return !cancelled;
  }

  function send(run: string, joints: readonly number[]) {
    const s = state.snapshot;
    if (cancelled || state.phase !== 'leased' || s?.phase !== 'active' || run !== s.run) return false;
    if (pending) {
      update({...state, error:'上一帧尚未确认，本次目标未发出。'});
      return false;
    }
    const target = quantizeTarget(joints, s.limits);
    const measured = s.joints && quantizeFeedback(s.joints, s.limits);
    if (!target || !measured) {
      update({...state, error:'目标或反馈不在四轴限位内，未发送。'});
      return false;
    }
    if (target.every((angle, i) => angle === measured[i])) {
      update({...state, error:'当前四轴已在目标刻度，未发送。'});
      return false;
    }
    return transmit(target);
  }

  async function release(value: string) {
    cancelTimer?.();
    releasing = true;
    const response = channel.exchange({action:'release', lease:value});
    if (!verify) { void response.catch(() => {}); return {}; }
    try {
      let {snapshot} = await response;
      if (snapshot.phase === 'waiting' && (state.snapshot?.phase === 'reserved' || state.snapshot?.phase === 'waiting')) {
        // Releasing before local start rotates the run. Never admit the
        // new run on this connection or imply that a stop was verified.
        if (!current(snapshot, true)) throw Error(changed);
        releasedWaiting = true;
        update({phase:'releasing', snapshot});
        return {};
      }
      if (!current(snapshot)) throw Error(changed);
      if (snapshot.phase === 'stopping') {
        update({phase:'releasing', snapshot:hideReadings(snapshot)});
        await new Promise<void>(resolve => {
          const cancel = host.schedule(resolve, 300);
          cancelVerification = () => { cancel(); resolve(); };
        });
        cancelVerification = undefined;
        if (!verify || !host.foreground()) return {};
        snapshot = (await channel.exchange({action:'state'})).snapshot;
        if (!current(snapshot)) throw Error(changed);
      }
      if (snapshot.phase === 'disabled' || snapshot.phase === 'unconfirmed')
        update({phase:'releasing', snapshot});
    } catch { failure = unconfirmed; }
    return {};
  }

  const work = Effect.scoped(Effect.gen(function*() {
    if (cancelled || !host.foreground()) return stop(revoked);
    yield* Effect.addFinalizer(() => Effect.sync(channel.close));
    yield* subscribe(() => host.link.listen(channel.receive));
    yield* withDeadline(login(host.link), 20_000);
    if (cancelled || !host.foreground()) return stop(revoked);
    const result = yield* fromPromise(() => channel.exchange({action:'state'}));
    if (cancelled || !host.foreground()) return stop(revoked);
    baseline = result.snapshot;
    if (baseline.phase !== 'waiting') {
      update({phase:'checking', snapshot:hideReadings(baseline)});
      return;
    }
    update({phase:'checked', snapshot:baseline});
    yield* Deferred.await(admission);
    let reserved: Receipt | undefined;
    lease = yield* remoteLease(async body => {
      if (body.action === 'release') return release(body.lease);
      allowed();
      reserved = await channel.exchange(body);
      return {lease:reserved.lease};
    }, async () => {
      allowed();
      const {snapshot} = await channel.exchange({action:'state'});
      allowed();
      if (!current(snapshot) || snapshot.phase !== 'waiting') throw Error(changed);
    });
    if (!reserved || cancelled) return;
    acknowledge(reserved);
    if (!cancelled) yield* Effect.never;
  })).pipe(Effect.catch(error => Effect.sync(() => { failure ??= error.message; })));

  function finish() {
    cancelTimer?.();
    const snapshot = hideReadings(state.snapshot);
    if (releasing && snapshot?.phase !== 'disabled' && !releasedWaiting && failure !== unconfirmed)
      failure = (failure || '') + unconfirmed;
    lease = undefined;
    return {phase:'closed', snapshot, error:failure} satisfies HeavyState;
  }
  function attach(cancel: () => void) { interrupt = cancel; if (cancelled) cancel(); }
  return {work, attach, claim, send, stop, finish};
}

export const openHeavy = Effect.fn('Vehicle.heavy')(function*(host: HeavyHost) {
  const state = yield* SubscriptionRef.make<HeavyState>(idleHeavy);
  const publish = yield* FiberSet.makeRuntime();
  const start = yield* FiberHandle.makeRuntime<never>();
  let active: ReturnType<typeof operation> | undefined;
  let disposed = false;
  const check = Effect.sync(() => {
    if (disposed || active || !host.foreground()) return;
    const owner = operation(host, next => {
      if (active === owner && !disposed) publish(SubscriptionRef.set(state, next));
    });
    active = owner;
    publish(SubscriptionRef.set(state, {phase:'checking'}));
    const fiber = start(Effect.ensuring(owner.work, Effect.suspend(() => {
      if (active !== owner) return Effect.void;
      active = undefined;
      const next = owner.finish();
      return disposed ? Effect.void : SubscriptionRef.set(state, next);
    })));
    owner.attach(() => fiber.interruptUnsafe());
  });
  const leave = () => active?.stop(revoked);
  yield* listen(host.events, 'blur', leave);
  yield* listen(host.events, 'pagehide', leave);
  yield* listen(host.page, 'visibilitychange', () => { if (!host.foreground()) leave(); });
  yield* Effect.addFinalizer(() => Effect.sync(() => { disposed = true; leave(); }));
  return {
    changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state), check,
    claim:(run: string) => Effect.sync(() => active?.claim(run)),
    send:(run: string, joints: readonly number[]) => Effect.sync(() => active?.send(run, joints) ?? false),
    release:Effect.sync(() => active?.stop(undefined, true)),
  };
});
export class HeavySession extends Context.Service<HeavySession, Effect.Success<ReturnType<typeof openHeavy>>>()('arena/HeavySession') {}

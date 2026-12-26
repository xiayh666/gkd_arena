import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import type {Definition} from '../api';
import {WorkspaceTransport} from '../core/http';
import {listen} from '../core/lifetime';
import {Notices} from '../core/notices';
import {observations} from '../core/sampling';
import type {SimResponse} from '../simulation/runtime';
import {teachingFrame, type ActiveRun} from '../teaching/motion';
import {magnetFeedback, remoteClient, remoteSession, timedOut, type RemoteState} from './remote';
import {controlValues} from './robot-control-input';

type Gesture = 'idle' | 'sending' | 'centering' | 'sent';
type Magnets = Effect.Success<ReturnType<typeof magnetFeedback>>;
export interface OperatorState {
  connected: boolean;
  claiming: boolean;
  interrupted: boolean;
  gesture: Gesture;
  pressed: string[];
  magnetMask: number;
  magnetStatus: Magnets;
}

export const initialOperator: OperatorState = {
  connected:false, claiming:false, interrupted:false, gesture:'idle', pressed:[], magnetMask:0, magnetStatus:{},
};

interface OperatorHost {
  robot: string;
  receiver: string;
  simulation?: SimResponse;
  enabled: boolean;
  profile: Definition['operator_profile'];
  yawEnabled: boolean;
  magnetsEnabled: boolean;
  toolAvailable: boolean;
  teaching: ActiveRun;
  now(): number;
  publish(state: OperatorState): void;
  focus(teaching: boolean): void;
  page: EventTarget;
  document: EventTarget & {readonly hidden: boolean};
}

const neutral = () => [0,0,0,0,0,2,2,0,0,0,0,0,0];

// One scope per receiver, shared by both docks. Only a deliberate unlock can
// start a lease. A stale response never gets to resume a released operator.
export const openOperator = Effect.fn('Control.openOperator')(function*(host: OperatorHost, session: typeof remoteSession = remoteSession) {
  const transport = yield* WorkspaceTransport;
  const notices = yield* Notices;
  const run = yield* FiberSet.makeRuntime<never>();
  const launch = yield* FiberHandle.makeRuntime<never>();
  const response: SimResponse = host.simulation ?? transport.send;
  const send = remoteClient(response, host.robot, host.receiver);
  const {teaching, profile, toolAvailable} = host;
  const sources = new Map<string, string>();
  let held = new Set<string>();
  let live = true, inTeaching = false, scale = 1, axisIndex = toolAvailable ? 8 : 0;
  let current: RemoteState | undefined;
  let state = initialOperator;
  let owner: object | undefined;
  function patch(change: Partial<OperatorState>) {
    state = {...state, ...change};
    if (live) host.publish(state);
  }

  function clear() {
    teaching.current = null;
    sources.clear();
    held.clear();
  }
  function stop(interrupted = false) {
    const active = !!owner;
    owner = undefined;
    current = undefined;
    clear();
    if (active) launch(Effect.void);
    patch({...initialOperator, magnetStatus:state.magnetStatus, interrupted});
  }

  function unlock(target: RemoteState) {
    clear();
    target.armStart = host.now() + 200;
    target.armEnd = target.armStart + 300;
    patch({claiming:false, connected:true, gesture:'sending', magnetMask:0, pressed:[]});
    host.focus(inTeaching);
  }

  // Keep the 20 ms sampling path synchronous. No effects, render callbacks
  // or publications are created for normal frames.
  function sample(now: number, remote: RemoteState) {
    const values = now < remote.armEnd ? neutral() : controlValues(held, scale);
    if (now >= remote.armStart && now < remote.armEnd) {
      values[4] = -660;
      if (profile === 'dual_arm') values[11] = 1;
    }
    if (!host.yawEnabled) values[0] = 0;
    if (profile === 'dual_arm' && now >= remote.armEnd) {
      const gain = held.has('brake') ? 0 : held.has('slow') ? .2 : held.has('fast') ? 1 : scale;
      const axis = (pos: string, neg: string) => Math.round(660 * gain * (Number(held.has(pos)) - Number(held.has(neg))));
      values[12] = axisIndex;
      values[4] = axis('arm-positive', 'arm-negative');
      if (axisIndex >= 8 && toolAvailable) {
        values[0] = values[1] = values[4] = values[7] = 0;
      } else if (axisIndex >= 8) {
        values[0] = axis('reach','retract');
        values[1] = axis('ArrowUp','ArrowDown');
        values[7] = axis('ArrowLeft','ArrowRight');
      }
      if (inTeaching) {
        values[0] = values[1] = values[2] = values[3] = values[4] = values[7] = 0;
        const active = teaching.current;
        if (active && (!active.pair || state.magnetMask === 3) && now - active.fresh <= 240 && !held.has('brake'))
          teachingFrame(active, now, values);
        else teaching.current = null;
      }
    }
    if (profile === 'dual_arm') values[9] = state.magnetMask;
    return values;
  }

  function requestUnlock(beforeClaim?: () => Promise<void>) {
    if (!live || !host.enabled || state.claiming || state.gesture === 'sending' || state.gesture === 'centering') return;
    if (current) return unlock(current);
    const token = owner = {};
    patch({claiming:true, interrupted:false});
    const fail = (message?: string) => {
      if (owner !== token) return;
      stop(!message);
      if (message) run(notices.post(message, 'error'));
    };
    launch(Effect.scoped(session(send, {
      ready(remote) {
        if (owner !== token) return;
        current = remote;
        unlock(remote);
      },
      gesture(gesture) {
        if (owner === token && gesture !== state.gesture) patch({gesture});
      },
      failed:fail,
      sample,
    }, beforeClaim)).pipe(Effect.catch(error => Effect.sync(() =>
      fail(timedOut(error) ? undefined : error.message || '接管失败')))));
  }

  function press(key: string, down: boolean, source = key) {
    if (!current || (down && (host.now() < current.armEnd || current.initializing))) return;
    if (down) {
      if (sources.get(source) === key) return;
      sources.set(source, key);
    } else if (!sources.delete(source)) return;
    held = new Set(sources.values());
    patch({pressed:[...held]});
  }

  function brake(down: boolean) {
    if (!current) return;
    clear();
    if (down && !inTeaching) {
      sources.set('Space','brake');
      held.add('brake');
    }
    patch({pressed:[...held]});
  }

  function selectSurface(teach: boolean) {
    if (inTeaching === teach) return;
    inTeaching = teach;
    clear();
    if (state.pressed.length) patch({pressed:[]});
  }

  function selectArm(value: number) {
    clear();
    axisIndex = value;
    if (state.pressed.length) patch({pressed:[]});
    host.focus(inTeaching);
  }

  function toggleMagnet(bit: number) {
    if (!host.magnetsEnabled || !current || state.gesture !== 'sent') return;
    patch({magnetMask:state.magnetMask ^ bit});
    host.focus(inTeaching);
  }

  host.publish(state);
  if (host.enabled && host.magnetsEnabled) {
    yield* Effect.forkScoped(observations({
      interval:250, timeout:1500,
      read:magnetFeedback(response, host.robot),
      accept:magnetStatus => patch({magnetStatus}),
      unavailable:() => patch({magnetStatus:{}}),
    }), {startImmediately:true});
  }
  yield* listen(host.page, 'blur', () => stop());
  yield* listen(host.page, 'pagehide', () => stop());
  yield* listen(host.document, 'visibilitychange', () => { if (host.document.hidden) stop(); });
  yield* Effect.addFinalizer(() => Effect.sync(() => { live = false; stop(); }));

  return {
    requestUnlock, stop: () => stop(), press, brake, selectSurface, selectArm, toggleMagnet,
    active: () => !!owner, connected: () => !!current, inTeaching: () => inTeaching,
    unlockUntil: () => current?.armEnd ?? Infinity,
    focus: () => host.focus(inTeaching),
    inputs(gain: number, arm: number) {
      scale = gain;
      axisIndex = arm >= 8 && !toolAvailable ? 0 : arm;
    },
    axis: () => axisIndex,
  };
});

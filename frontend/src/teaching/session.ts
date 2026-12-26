import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import {WorkspaceTransport} from '../core/http';
import {observations} from '../core/sampling';
import {poll} from '../core/tasks';
import type {SimResponse} from '../simulation/runtime';
import {distance} from './arm-clearance';
import {errorAt, fk, rad, solvePose, teachingTarget, type Pose} from './arm-se3';
import {openBench, type BenchSend} from './bench';
import {teachingFeedback} from './feedback';
import {setRealAxes} from './heavy-limits';
import {LeftTrajectory, teachingDefaults} from './heavy-trajectory';
import {advanceTeaching, teachingRoute, type ActiveRun} from './motion';
import {closure, grasp, pairedPlan, type PairPath} from './paired-arm';

type Measurement = Effect.Success<ReturnType<typeof teachingFeedback>>;
type Plan = {goal: Pose; q: number[]};
type Preview = ReturnType<typeof teachingRoute>;
export interface TeachingState {
  sample: number[][] | null;
  lock: Pose | null;
  pairPreview: PairPath | null;
  preview: Preview | null;
  plan: Plan | null;
  motion: Measurement['bench'] | null;
  feedback: Measurement['measured'] | null;
  simVelocity: number[] | null;
  simLimits: typeof teachingDefaults;
  running: boolean;
  status: string;
  busy: boolean;
  controlError: string;
}
export const initialTeaching: TeachingState = {
  sample:null, lock:null, pairPreview:null, preview:null, plan:null, motion:null, feedback:null,
  simVelocity:null, simLimits:teachingDefaults, running:false, status:'', busy:false, controlError:'',
};

interface TeachingHost {
  robot: string;
  enabled: boolean;
  run: ActiveRun;
  simulation?: SimResponse;
  bench?: BenchSend;
  now(): number;
  publish(snapshot: TeachingState): void;
}

const zero = [0,0,0,0];
const lockedAt = (state: TeachingState, side: number) => state.running && (side !== 0 || !!state.lock);
export function teachingView(state: TeachingState, side: number, run: ActiveRun) {
  const {sample, plan, lock, pairPreview} = state;
  const q = sample?.[side] ?? zero, actual = fk(q), goal = plan?.goal ?? actual;
  const pairedSolution = pairPreview?.points.at(-1) ?? run.current?.pair?.points.at(-1);
  const solution = lock ? (pairedSolution?.[side] ?? plan?.q ?? q) : (plan?.q ?? q);
  const error = errorAt(solution, goal);
  return {q, actual, goal, pairedSolution, solution, error, locked:lockedAt(state, side),
    reachable:!!lock || (error.mm <= 3 && error.degrees <= 2)};
}

// There is one preview per target. The delay coalesces pointer movement and
// subsequent passes only recompute when the measured start pose changes.
const watchPreview = Effect.fn('Teaching.preview')(function*(
  plan: Plan, lock: Pose | null, side: number, gain: number,
  read: () => number[][] | null, publish: (patch: Partial<TeachingState>) => void,
) {
  let last: number[] | null = null;
  const refresh = Effect.sync(() => {
    const current = read();
    if (!current) return;
    const flat = current.flat();
    if (last && distance(last, flat) < .0005) return;
    last = flat;
    if (!lock) return publish({preview:teachingRoute(current[side], plan.q, side, current[1-side])});
    try {
      const pair = pairedPlan(current, side, plan.goal, lock, gain);
      publish({pairPreview:pair, status:'双臂路径可行 · 路径避碰已暂停',
        preview:{path:[pair.points.at(-1)![side]], hit:''}});
    } catch (error) {
      publish({preview:null, pairPreview:null, status:(error as Error).message});
    }
  });
  yield* Effect.delay(poll(refresh, 500), 75);
});

// One simulation or dedicated bench owns its observations, pending preview,
// target and active trajectory. Replacing the source revokes all four.
export const openTeaching = Effect.fn('Teaching.openSession')(function*(host: TeachingHost) {
  const transport = yield* WorkspaceTransport;
  const preview = yield* FiberHandle.makeRuntime<never>();
  const {run} = host;
  const real = !!host.bench;
  let state = initialTeaching;
  let live = true, stamp = 0, side = 0, gain = 1, connected = false;
  const view = () => teachingView(state, side, run);

  function update(change: Partial<TeachingState>, reset = false) {
    if (!live) return;
    const next = {...state, ...change};
    const changed = reset || next.lock !== state.lock || next.plan !== state.plan ||
      !!next.sample !== !!state.sample || lockedAt(next, side) !== lockedAt(state, side);
    state = next;
    if (changed) {
      state = {...next, preview:null, pairPreview:null};
      preview(next.plan && next.sample && !lockedAt(next, side) && view().reachable
        ? watchPreview(next.plan, next.lock, side, gain, () => state.sample, update)
        : Effect.void);
    }
    host.publish(state);
  }
  function stop(status = '已停止') {
    if (!live) return;
    run.current = null;
    update({running:false, status});
  }
  function lost() {
    if (!live) return;
    if (run.current || state.running) {
      run.current = null;
      update({sample:null, running:false, status:'反馈中断，已停止'});
    } else update({sample:null});
  }
  function accept({q, both, bench, measured, velocity}: Measurement) {
    if (!live) return;
    const change: Partial<TeachingState> = {sample:q};
    if (bench) {
      change.status = bench.message ?? '';
      change.motion = bench;
      change.feedback = measured ?? null;
      if (measured) setRealAxes(measured.axes);
    } else change.simVelocity = velocity;
    stamp = host.now();
    if (!real && !!both !== !!state.lock) {
      run.current = null;
      return update({...change, lock:both ? grasp(q) : null, plan:null, running:false,
        status:both ? '双臂已吸附，已锁定相对位姿' : '双吸附解除，已停止联动'});
    }
    const end = state.running && !run.current ? '已停止' : advanceTeaching(run, q, both, stamp);
    if (end) {
      run.current = null;
      change.running = false;
      change.status = end;
    }
    update(change);
  }

  const bench = host.bench ? yield* openBench(host.bench, {busy:busy => update({busy}), lost}) : undefined;
  host.publish(state);
  if (host.enabled) {
    yield* Effect.forkScoped(observations({
      interval:80, timeout:220, read:teachingFeedback(host.simulation ?? transport.send, host.robot, real),
      accept, unavailable:lost,
    }), {startImmediately:true});
  }
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    live = false;
    run.current = null;
  }));

  function inputs(selected: number, scale: number, ready: boolean) {
    if (!live) return;
    const changed = side !== selected;
    const reset = changed || gain !== scale;
    connected = ready;
    side = selected;
    gain = scale;
    if (state.running && (!ready || changed || !run.current)) stop();
    if (reset) update(changed ? {plan:null, status:''} : {}, true);
  }
  function move(goal: Pose) {
    const {q, locked} = view();
    if (locked) return;
    update({plan:{goal, q:state.lock ? q : teachingTarget(solvePose(q, goal, side).q, side)}, status:''});
  }
  function adjust(index: number, degrees: number) {
    const {solution, locked} = view();
    if (locked) return;
    const next = solution.slice();
    next[index] = degrees * rad;
    const q = teachingTarget(next, side);
    update({plan:{q, goal:fk(q)}, status:''});
  }
  function updateSim(path: string, value: number) {
    if (!live || real) return;
    const next = {...state.simLimits, [path.slice(1)]:value};
    if (run.current) run.current.settings = next;
    update({simLimits:next});
  }

  // A preview never writes an actuator target. Validate the latest feedback
  // again at the explicit command, including after potentially costly routing.
  function execute(aligning: boolean, unlockUntil: () => number) {
    const {sample, plan, lock, pairPreview, simLimits, preview} = state;
    if (!live || !host.enabled || state.busy || aligning || !connected || !plan || !sample || !preview || preview.hit) return;
    const {q, solution, reachable, locked} = view();
    if (!reachable || locked) return;
    const time = host.now();
    if (time - stamp > 240) return update({status:'等待最新反馈'});
    if (bench) {
      bench.target(solution, {failure:() => update({status:'发送失败'})});
      return;
    }
    const ready = unlockUntil();
    if (!ready) return update({status:'请先发送解锁手势'});
    if (time < ready) return update({status:'请等待解锁手势完成'});
    const other = sample[1-side];
    if (lock) {
      if (!pairPreview) return;
      const error = closure(sample, lock);
      if (error.mm > 8 || error.degrees > 2 || distance(pairPreview.points[0].flat(), sample.flat()) > .025)
        return update({status:'双臂起点已变化，请重新预览'});
      run.current = {side, pair:pairPreview, start:q, end:pairPreview.points.at(-1)![side], remaining:[], other,
        settings:simLimits, time, fresh:stamp, gain};
      return update({running:true, status:'双臂联动中'});
    }
    const checked = teachingRoute(q, solution, side, other);
    if (checked.hit) return update({preview:checked, status:'未找到可行路径'});
    const now = host.now();
    if (now - stamp > 240) return update({preview:checked, status:'等待最新反馈'});
    const trajectory = side === 0 ? (run.current?.trajectory ?? new LeftTrajectory(q, now)) : undefined;
    if (trajectory) trajectory.doneAt = null;
    run.current = {side, trajectory, settings:simLimits, start:q, end:checked.path[0],
      remaining:checked.path.slice(1), other, time:now, fresh:stamp, gain};
    update({preview:checked, running:true, status:'执行中'});
  }

  function disable() {
    update({sample:null});
    bench?.disable({
      success:() => update({status:'失能请求已发送'}),
      failure:() => update({status:'连接中断，请检查台架'}),
    });
  }
  function control(action: string) {
    update({controlError:''});
    bench?.control(action, {
      success:() => { if (action === 'home') update({plan:null}); },
      failure:() => update({controlError:'控制请求失败，请检查台架状态'}),
    });
  }
  return {
    inputs, stop, move, adjust, updateSim, execute, control, disable,
    align:bench?.align,
    calibrate:(key: 'sample' | 'reset') => bench?.calibrate(key, {failure:() => update({status:'请求失败'})}),
    reset:() => update({plan:null, status:''}),
    adopt:() => {
      const {solution} = view();
      update({plan:{q:solution, goal:fk(solution)}});
    },
  };
});

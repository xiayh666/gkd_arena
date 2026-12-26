import {interpolate, teachingTarget} from './arm-se3';
import {distance, obstacles, route, segment} from './arm-clearance';
import {closure, pairedFrame, pairAt, type PairPath} from './paired-arm';
import type {LeftTrajectory, MotionLimits} from './heavy-trajectory';

// Temporarily pause clearance checks across Heavy simulation teaching entry points.
export const calibrationPreview = true;
export function teachingRoute(start: number[], goal: number[], side: number, other: number[]) {
  return calibrationPreview ? {path:[teachingTarget(goal, side)], hit:''} : route(start, goal, side, other);
}

export type TeachingRun = {
  pair?: PairPath;
  trajectory?: LeftTrajectory;
  settings: MotionLimits;
  side: number;
  start: number[];
  end: number[];
  time: number;
  fresh: number;
  gain: number;
  other: number[];
  remaining: number[][];
};
export type ActiveRun = {current: TeachingRun | null};

export function teachingFrame(run: TeachingRun, now: number, values: number[]) {
  if (run.pair) {
    pairedFrame(pairAt(run.pair, (now - run.time) / 1000), values);
    return;
  }
  const q = run.trajectory?.advance(run.end, now, run.settings, run.gain) ??
    interpolate(run.start, run.end, (now - run.time) / 1000, run.gain).q;
  values[12] = 12 + run.side;
  values[7] = Math.round(660 * run.gain);
  const command = teachingTarget(q, run.side);
  [0,1,4,8].forEach((channel, i) => values[channel] = Math.round(command[i] * 660 / Math.PI));
}

// The frame loop and feedback loop share the same active trajectory. Only
// a verified sample renews it. A returned reason ends the whole run.
export function advanceTeaching(active: ActiveRun, q: number[][], both: boolean, now: number) {
  const run = active.current;
  if (!run) return;
  const elapsed = (now - run.time) / 1000;
  if (run.pair) {
    const error = closure(q, run.pair.lock);
    const end = run.pair.points.at(-1)!;
    if (now - run.fresh > 240 || !both) return '双臂反馈中断';
    if (error.mm > 8 || error.degrees > 2) return '双臂相对偏差超限，已同时停止';
    if (distance(q.flat(), pairAt(run.pair, elapsed).flat()) > .10) return '双臂跟踪滞后，已同时停止';
    if (elapsed >= run.pair.duration && distance(q.flat(), end.flat()) < .025) return '双臂已到位';
    if (elapsed > run.pair.duration + 3) return '双臂未同时到位，已停止';
    run.fresh = now;
    return;
  }
  if (now - run.fresh > 250) return '反馈中断，已停止';
  const current = q[run.side], other = q[1 - run.side];
  const aim = teachingTarget(run.trajectory?.q ?? interpolate(run.start, run.end, elapsed + .25, run.gain).q, run.side);
  const hit = !calibrationPreview && segment(current, aim, obstacles(run.side, other));
  if (hit) return '已停止 · 可能碰到' + hit;
  if (distance(other, run.other) > .015) return '另一臂已移动，请重新规划';
  run.fresh = now;
  const done = run.trajectory ? run.trajectory.doneAt !== null : interpolate(run.start, run.end, elapsed, run.gain).done;
  if (!done) return;
  const arrived = run.end.every((v, i) => Math.abs(current[i] - v) < .015);
  if (arrived && run.remaining.length) {
    const end = run.remaining[0];
    const blocked = !calibrationPreview && segment(current, end, obstacles(run.side, other));
    if (blocked) return '已停止 · 可能碰到' + blocked;
    active.current = {...run, time:now, start:current, end, remaining:run.remaining.slice(1)};
  } else if (arrived) return '已到位';
  else if (run.trajectory ? now - run.trajectory.doneAt! > 3000 : interpolate(run.start, run.end, elapsed - 3, run.gain).done)
    return '未到位，请检查解锁和干涉';
}

import {fk, rad, solvePoseWithin} from '../../teaching/arm-se3';
import defaults from '../../teaching/heavy-planner.json';
import {jointStep, quantizeTarget, type HeavySnapshot, type JointVector} from './protocol';

export type Travel = HeavySnapshot['limits'];
export type Mode = 'joints' | 'xyz';
export type Draft = {mode:Mode; seed:JointVector; fields:string[]};
export type Preview = {target?:JointVector; residual?:number; issue?:string};
export const axes = ['基座', '肩', '肘', '腕'];
export const xyz = ['X', 'Y', 'Z'];
const grid = (v:number) => Math.round(v / jointStep) * jointStep;
const referenceRange = (i:number):[number,number] =>
  [grid(defaults[i].plan_min_rad), grid(defaults[i].plan_max_rad)];
export const referenceLimits:Travel = [referenceRange(0), referenceRange(1), referenceRange(2), referenceRange(3)];
export const point = (q:JointVector) => fk(q).p.multiplyScalar(1000).toArray();
const degrees = (x:number) => Number((x / rad).toFixed(2));

// A geometric illustration for the disconnected editor. Only a new draft
// seeded from measured joints can become a live command.
export function illustration(limits:Travel):JointVector {
  const mid = (i:number) => Math.round((limits[i][0] + limits[i][1]) / (2 * jointStep)) * jointStep;
  return [mid(0), mid(1), mid(2), mid(3)];
}

export function draft(mode:Mode, seed:JointVector):Draft {
  const values = mode === 'xyz' ? point(seed).map(x => Number(x.toFixed(2))) : seed.map(degrees);
  return {mode, seed, fields:values.map(String)};
}

export function preview({mode, seed, fields}:Draft, limits:Travel):Preview {
  const values = fields.map(raw => raw.trim() ? Number(raw) : NaN);
  if (values.length !== (mode === 'xyz' ? 3 : 4) || !values.every(Number.isFinite)) return {issue:'请填完整目标数值。'};
  if (mode === 'joints') {
    const q = values.map((angle, i) => {
      const [lo, hi] = limits[i];
      // A rounded endpoint displayed to the operator must round-trip.
      return angle === degrees(lo) ? lo : angle === degrees(hi) ? hi : angle * rad;
    });
    const target = quantizeTarget(q, limits);
    if (target) return {target};
    const index = q.findIndex((x,i) => x < limits[i][0] || x > limits[i][1]);
    if (index < 0) return {issue:'该角度无法转换成四轴目标。'};
    const [lo, hi] = limits[index].map(degrees);
    return {issue:axes[index] + '超出限位（' + lo + '° 至 ' + hi + '°）。'};
  }
  if (values.some(x => Math.abs(x) > 1000)) return {issue:'目标超出左臂工作范围。'};
  const goal = fk(seed);
  goal.p.fromArray(values).multiplyScalar(.001);
  // XYZ fixes position only. Keep one start pose throughout an edit so
  // intermediate keystrokes and new feedback never move the solver's seed.
  const solution = solvePoseWithin(seed, goal, limits, 0);
  const target = quantizeTarget(solution.q, limits);
  if (!target) return {issue:'无法在关节限位内解算目标。'};
  const residual = fk(target).p.distanceTo(goal.p) * 1000;
  return {target, residual, issue:residual > 3
    ? '目标无法到达，最近解偏差 ' + residual.toFixed(2) + ' mm，已禁止执行。' : undefined};
}

import {expect, test} from 'vitest';
import {limits} from '@/teaching/heavy-limits';
import {draft, illustration, point, preview, referenceLimits, type Travel} from '@/vehicle/heavy/preview';
import {jointStep, quantizeTarget, type JointVector} from '@/vehicle/heavy/protocol';

const travel:Travel = [[-10*jointStep,10*jointStep],[0,400*jointStep],[0,500*jointStep],[-200*jointStep,100*jointStep]];
const initial:JointVector = [0,200*jointStep,300*jointStep,0];

test('joint endpoint readouts round-trip but missing or out-of-range angles never produce commands', () => {
  for (const endpoint of travel[0]) {
    const pose:JointVector = [endpoint,initial[1],initial[2],initial[3]];
    expect(preview(draft('joints',pose),travel).target).toEqual(pose);
  }
  for (const x of ['', 'NaN', 'Infinity', '3', '-3']) {
    const entry = draft('joints', initial);
    entry.fields[0] = x;
    expect(preview(entry,travel)).toMatchObject({issue:expect.any(String)});
    expect(preview(entry,travel).target).toBeUndefined();
  }
});

test('the built-in preview round-trips every displayed travel endpoint', () => {
  for (const i of [0,1,2,3]) {
    for (const angle of referenceLimits[i]) {
      const seed = illustration(referenceLimits);
      seed[i] = angle;
      expect(preview(draft('joints',seed),referenceLimits).target).toEqual(seed);
    }
  }
});

test('XYZ reports final quantized endpoint error using the supplied limits without changing the shared planner', () => {
  const before = limits(0);
  const reference = illustration(referenceLimits);
  const input = draft('xyz',initial);
  const goal = point([6*jointStep,initial[1],initial[2],initial[3]]);
  input.fields = goal.map(String);
  const result = preview(input,travel);
  expect(result.issue).toBeUndefined();
  expect(result.target).toEqual(quantizeTarget(result.target!,travel));
  const reached = point(result.target!);
  expect(result.residual).toBeCloseTo(Math.hypot(...goal.map((x,i) => x - reached[i])),7);
  expect(result.residual).toBeLessThan(3);
  expect(preview({...input,fields:['990','990','990']},travel).issue).toMatch(/无法到达/);
  expect(limits(0)).toEqual(before);
  expect(illustration(referenceLimits)).toEqual(reference);
});

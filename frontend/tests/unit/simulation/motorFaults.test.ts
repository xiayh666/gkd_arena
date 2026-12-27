import {expect, test, vi} from 'vitest';
import {applyMotorFaults, checkMotorFaultCommand, readMotorFaults, type MotorFaultCommand} from '@/simulation/motorFaults';

function drive(id:string) {
  const values = [0,0];
  return {
    id, motors:[{name:'left'}, {name:'right'}], values,
    read:(i:number) => values[i],
    write:vi.fn((i:number, mode:number) => {values[i] = mode; return 0;}),
  };
}

test('the worker addresses an individual motor, preserves its peers, and reports the actual codes after reset', () => {
  const one = drive('first'), two = drive('second');
  const robots = [one, two];
  const left = {robot:'first', motor:'left', fault:'powerLoss'} as const;
  const other = {robot:'second', motor:'left', fault:'communicationLoss'} as const;
  const right = {robot:'first', motor:'right', fault:'frameError'} as const;
  expect(applyMotorFaults(robots, {op:'set', ...other})).toEqual([other]);
  expect(applyMotorFaults(robots, {op:'set', ...left})).toEqual([left, other]);
  expect(applyMotorFaults(robots, {op:'set', ...right})).toEqual([left, right, other]);
  expect(one.values).toEqual([1,3]);
  expect(two.values).toEqual([2,0]);
  expect(applyMotorFaults(robots, {op:'set', ...left, fault:'none'})).toEqual([right, other]);
  one.values[0] = 1;
  const current = applyMotorFaults(robots, {op:'inspect'});
  expect(readMotorFaults(robots, current)).toEqual([left, right, other]);
  expect(one.write).toHaveBeenCalledTimes(3);
  expect(applyMotorFaults(robots, {op:'reset'})).toEqual([]);
  expect(one.values).toEqual([0,0]);
  expect(two.values).toEqual([0,0]);
});

test('unknown operations, robots, motors or modes are rejected before any virtual device changes', () => {
  const robot = drive('r');
  const set = {op:'set', robot:'r', motor:'right', fault:'frameError'};
  for (const change of [{op:'other'}, {motor:'gone'}, {robot:'missing'}, {fault:'unknown'}]) {
    const command = {...set,...change} as MotorFaultCommand;
    expect(() => checkMotorFaultCommand([robot], command)).toThrow();
    expect(() => applyMotorFaults([robot], command)).toThrow();
  }
  expect(robot.write).not.toHaveBeenCalled();
});

test('rejected and inconsistent device writes and invalid reports never masquerade as success', () => {
  const robot = drive('r');
  const target = {robot:'r', motor:'left', fault:'powerLoss'} as const;
  for (const code of [-1,0]) {
    robot.write.mockReturnValueOnce(code);
    expect(() => applyMotorFaults([robot], {op:'set',...target})).toThrow('未接受');
  }
  for (const packet of [null, [null], [target,target], [{...target,fault:'none'}], [{...target,motor:'bad'}]]) {
    expect(() => readMotorFaults([robot], packet)).toThrow();
  }
  robot.values[0] = 4;
  expect(() => applyMotorFaults([robot], {op:'inspect'})).toThrow('无法读取');
});

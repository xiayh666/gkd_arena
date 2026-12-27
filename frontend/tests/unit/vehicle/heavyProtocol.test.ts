import {expect, test} from 'vitest';
import {
  benchValues, decodeBenchReply, jointStep, quantizeFeedback, quantizeTarget, validBenchMessage, type HeavySnapshot,
} from '@/vehicle/heavy/protocol';

const interval:[number,number] = [-10 * jointStep, 10 * jointStep];
const snapshot:HeavySnapshot = {
  protocol:'heavy-left-v1', run:'1'.repeat(32), phase:'active', message:'', ageMs:10,
  joints:[0,0,0,0], velocities:[0,0,0,0], limits:[interval, interval, interval, interval],
};
const ticket = 'a'.repeat(64), lease = 'b'.repeat(64);
const reply = {type:'bench', id:1, state:'ok', snapshot, ticket};
const command = {type:'bench', id:2, ticket, request:{action:'send', lease, sequence:1, values:benchValues()}};

test('the preview and wire use one four-axis grid with a distinct idle pulse', () => {
  const target = quantizeTarget([1.1, -2.2, 3.3, -10].map(n => n * jointStep), snapshot.limits);
  expect(target).toEqual([1,-2,3,-10].map(n => n * jointStep));
  expect(benchValues(target)).toEqual([1,-2,0,0,3,2,2,0,-10,0,0,0,12]);
  expect(benchValues()).toEqual([0,0,0,0,0,2,2,0,0,0,0,0,0]);
  expect(benchValues([0,0,0,0])[12]).toBe(12);
  for (const invalid of [[0,0,0], [0,0,0,0,0], [0,0,NaN,0], [0,0,0,Infinity],
    [0,0,-10.01 * jointStep,0], [10.01 * jointStep,0,0,0], new Array<number>(4)])
    expect(quantizeTarget(invalid, snapshot.limits)).toBeUndefined();
});

test('a bench frame cannot carry arbitrary channels, actions, extra keys or stale credentials', () => {
  const request = command.request;
  expect(validBenchMessage(command)).toBe(true);
  expect(validBenchMessage({...command, request:{...request, values:benchValues([0,0,0,0])}})).toBe(true);
  for (const patch of [{id:0}, {id:1.5}, {id:2 ** 53}, {ticket:'invalid'}, {ticket:undefined}, {extra:true},
    {request:{action:'state'}}, {request:{action:'release', lease}}, {request:{action:'start'}}])
    expect(validBenchMessage({...command, ...patch})).toBe(false);
  for (const patch of [{extra:1}, {sequence:0}, {sequence:2 ** 53}, {lease:'bad'}, {values:[0]},
    ...[[0,1],[2,1],[5,3],[9,1],[11,2],[12,11],[4,661],[1,-661],[8,.1]]
      .map(([i,n]) => { const values = benchValues(); values[i] = n; return {values}; })])
    expect(validBenchMessage({...command, request:{...request, ...patch}})).toBe(false);
});

test('the one-step tolerance is for comparison only and cannot widen target limits', () => {
  const raw = [11, -11, 2.1, 4.9].map(n => n * jointStep);
  const before = [...raw];
  expect(quantizeFeedback(raw, snapshot.limits)).toEqual([10,-10,2,5].map(n => n * jointStep));
  expect(raw).toEqual(before);
  expect(quantizeTarget(raw, snapshot.limits)).toBeUndefined();
  expect(quantizeTarget([interval[1] + Number.EPSILON,0,0,0], snapshot.limits)).toBeUndefined();
  expect(quantizeFeedback([11.01 * jointStep,0,0,0], snapshot.limits)).toBeUndefined();
});

test('a local confirmation is valid only beside a lease in a reserved snapshot', () => {
  const claim = {...reply, lease, confirmation:'c1d2e3',
    snapshot:{...snapshot,phase:'reserved',joints:null,velocities:null,ageMs:null}};
  expect(decodeBenchReply(claim)).toEqual(claim);
  for (const patch of [{confirmation:undefined},{confirmation:'00000'},{confirmation:'zzzzzz'},
    {lease:undefined},{snapshot}]) expect(decodeBenchReply({...claim,...patch})).toBeUndefined();
  expect(decodeBenchReply({...reply, confirmation:claim.confirmation})).toBeUndefined();
});

test('the response schema rejects malformed envelopes, inconsistent feedback and invalid limits', () => {
  expect(decodeBenchReply(reply)).toEqual(reply);
  expect(decodeBenchReply({type:'bench', id:1, state:'busy'})?.state).toBe('busy');
  for (const patch of [{extra:0}, {ticket:ticket.toUpperCase()}, {id:2 ** 53}, {id:-1},
    {state:'expired'}, {snapshot:undefined}, {state:'unknown'}])
    expect(decodeBenchReply({...reply, ...patch})).toBeUndefined();
  for (const patch of [{protocol:'unknown'}, {run:'bad'}, {phase:'disabled'}, {extra:true},
    {ageMs:-1}, {ageMs:200}, {ageMs:1.5}, {ageMs:null}, {velocities:null}, {joints:[0,0,0]},
    {joints:[0,0,0,0,0]}, {joints:[0,0,Infinity,0]}, {message:lease}, {message:'x'.repeat(161)},
    {limits:[interval]}, ...[[0,0],[1,-1],[0,.001],[-2 * Math.PI,0]].map(pair => ({limits:Array(4).fill(pair)}))])
    expect(decodeBenchReply({...reply, snapshot:{...snapshot, ...patch}})).toBeUndefined();
});

import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {remoteLease} from '@/control/lease';
import {run} from '@/core/tasks';

test('cancel before admission never claims a remote', async () => {
  const send = vi.fn(async () => ({lease:'unused'}));
  const controller = new AbortController();
  const job = run(Effect.scoped(remoteLease(send, () => new Promise<void>(() => {}))), controller.signal);
  controller.abort();
  await expect(job).rejects.toMatchObject({name:'AbortError'});
  expect(send).not.toHaveBeenCalled();
});

test('a rejected runtime check prevents claiming and is returned to the operator', async () => {
  const send = vi.fn(async () => ({lease:'unused'}));
  const verify = vi.fn(async () => { throw Error('scene changed'); });
  await expect(run(Effect.scoped(remoteLease(send, verify)))).rejects.toThrow('scene changed');
  expect(verify).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

test('late admission is released once without entering the control loop', async () => {
  let reply!: (lease: {lease:string}) => void;
  const send = vi.fn(async (request: {action:string}) => request.action === 'claim'
    ? new Promise<{lease:string}>(resolve => { reply = resolve; }) : {});
  const begin = vi.fn();
  const controller = new AbortController();
  const job = run(Effect.scoped(Effect.map(remoteLease(send), begin)), controller.signal);
  controller.abort();
  reply({lease:'late'});
  await expect(job).rejects.toMatchObject({name:'AbortError'});
  expect(begin).not.toHaveBeenCalled();
  expect(send.mock.calls).toEqual([[{action:'claim'}], [{action:'release', lease:'late'}]]);
});

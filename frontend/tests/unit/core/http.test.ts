import * as Effect from 'effect/Effect';
import {afterEach, expect, test, vi} from 'vitest';
import {exchange, WorkspaceTransport} from '@/core/http';

afterEach(() => { vi.useRealTimers(); });

test('preparation failure does not submit through the fallback sender', async () => {
  const send = vi.fn();
  const prepare = vi.fn(async () => { throw Error('没有权限'); });
  const task = Effect.provideService(exchange('project', 'PATCH', {body:{revision:'1'}}),
    WorkspaceTransport, {send, prepare});
  await expect(Effect.runPromise(task)).rejects.toMatchObject({
    _tag:'TransportError', kind:'transport', message:'没有权限',
  });
  expect(prepare).toHaveBeenCalledWith('/api/v1/project', expect.objectContaining({
    method:'PATCH', body:'{"revision":"1"}', signal:expect.any(AbortSignal),
  }));
  expect(send).not.toHaveBeenCalled();
});

test('the response deadline still covers body decoding after a prepared submission', async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const submit = vi.fn(async (_signal: AbortSignal) => {
    const response = Response.json({});
    vi.spyOn(response, 'json').mockImplementation(() => new Promise<never>(() => {}));
    return response;
  });
  const task = Effect.provideService(exchange('project'), WorkspaceTransport, {send, prepare:async () => submit});
  const failure = expect(Effect.runPromise(task)).rejects.toMatchObject({_tag:'TransportError', kind:'timeout'});
  await vi.advanceTimersByTimeAsync(10_100);
  await failure;
  expect(submit).toHaveBeenCalledOnce();
  expect(submit.mock.calls[0][0].aborted).toBe(true);
  expect(send).not.toHaveBeenCalled();
});

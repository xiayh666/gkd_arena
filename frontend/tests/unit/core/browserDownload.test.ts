import {afterEach, expect, test, vi} from 'vitest';
import {browserDownload} from '@/core/browserDownload';
import {run} from '@/core/tasks';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup() {
  vi.useFakeTimers();
  const anchor = {click:vi.fn(), remove:vi.fn()};
  const revoke = vi.fn();
  vi.stubGlobal('document', {createElement:() => anchor, body:{append: vi.fn()}});
  vi.stubGlobal('URL', {createObjectURL:() => 'blob:demo', revokeObjectURL:revoke});
  return {anchor, revoke};
}

test('an already cancelled download cannot publish a link', async () => {
  const {anchor} = setup();
  await expect(run(browserDownload(new Blob(), 'test.log'), AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(anchor.click).not.toHaveBeenCalled();
});

test.each([true, false])('always releases the URL after the browser read window, click failure = %s', async fail => {
  const {anchor, revoke} = setup();
  if (fail) anchor.click.mockImplementation(() => {throw Error('blocked');});
  const result = run(browserDownload(new Blob(), 'test.log', 200));
  if (fail) await expect(result).rejects.toThrow('blocked');
  else await expect(result).resolves.toBe('test.log');
  expect(anchor).toMatchObject({download:'test.log', href:'blob:demo'});
  expect(anchor.remove).toHaveBeenCalledOnce();
  expect(revoke).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(300);
  expect(revoke).toHaveBeenCalledWith('blob:demo');
});

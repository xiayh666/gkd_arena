import {act, cleanup, renderHook} from '../../fixtures/render';
import {afterEach, expect, test, vi} from 'vitest';
import {useDesktopWebots} from '@/desktop/useDesktopWebots';
import {DesktopOffline} from '@/desktop/desktop-webots';
import type {SceneDocument} from '@/api';

const saved: SceneDocument = {key:'demo', revision:'v1', document:{id:'test', robots:[]}};
const running = {
  protocol:'arena-desktop-v1', binding:{project:'arena', key:'demo', revision:'v1', run:'first'},
  scene:{id:'test', phase:'running', physics_running:true, competition_enabled:false, robots:[]},
};

afterEach(() => {
  cleanup();
  window.localStorage?.removeItem('arena.desktop.connected.v1');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('a slow status timeout revokes control even when the next poll is due', async () => {
  vi.useFakeTimers();
  let stalled = false;
  const fetch = vi.fn(async (url:string) => {
    if (url.endsWith('/catalog')) return Response.json({scene_id:'test', robots:[], device_models:[]});
    if (stalled) {
      await new Promise(resolve => setTimeout(resolve, 2400));
      throw new DesktopOffline();
    }
    return Response.json(running);
  });
  vi.stubGlobal('fetch', fetch);
  const {result} = renderHook(() => useDesktopWebots('arena', saved, false));
  await act(() => result.current.connect());
  expect(result.current.run).toBe('first');
  stalled = true;
  await act(() => vi.advanceTimersByTimeAsync(1800 + 2400));
  expect(result.current.available).toBe(false);
  expect(result.current.run).toBeUndefined();
  await expect(result.current.control('robots/a/arm-positions', {})).rejects.toThrow('没有绑定');
  stalled = false;
  await act(() => vi.advanceTimersByTimeAsync(1800));
  expect(result.current.run).toBe('first');
  expect(fetch.mock.calls.every(([url]) => /\/(status|catalog)$/.test(url))).toBe(true);
});

test('stopping after an edit still targets the observed run and never retries on a conflict', async () => {
  const fetch = vi.fn(async (url:string, _options:RequestInit) => {
    if (url.endsWith('/scene/stop')) {
      return Response.json({message:'已切换'}, {status:409});
    }
    if (url.endsWith('/catalog')) return Response.json({scene_id:'test', robots:[], device_models:[]});
    return Response.json(running);
  });
  vi.stubGlobal('fetch', fetch);
  const {result, rerender} = renderHook((dirty:boolean) => useDesktopWebots('arena', saved, dirty), {initialProps:false});
  await act(() => result.current.connect());
  rerender(true);
  expect(result.current.run).toBeUndefined();
  expect(result.current.own).toBe(true);
  await act(() => result.current.stop());
  const stops = fetch.mock.calls.filter(([url]) => url.endsWith('/scene/stop'));
  expect(stops).toHaveLength(1);
  expect(new Headers(stops[0][1].headers).get('X-Arena-Run')).toBe('first');
});

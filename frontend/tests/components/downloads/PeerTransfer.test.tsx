import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {afterEach, expect, test, vi} from 'vitest';
import {connectionFor, ResourceLink, type Connection} from '@/downloads/connection';
import {ResourcePeer, type PeerRoute} from '@/downloads/peer';
import {PeerDownloads, PeerStatus, useSaveResource} from '@/downloads/PeerTransfer';
import {act, cleanup, fireEvent, render, screen, waitFor} from '../../fixtures/render';

afterEach(cleanup);

function SaveButton() {
  const save = useSaveResource();
  return <button onClick={() => save({name:'测试件', filename:'part.glb', path:'/part.glb', size:42})}>下载</button>;
}

test('status and file progress follow the active route without restarting the save', async () => {
  let route: PeerRoute | undefined;
  const listeners = new Set<() => void>();
  const select = (next?: PeerRoute) => act(() => {
    route = next;
    listeners.forEach(notify => notify());
  });
  const receive = vi.fn(() => Effect.never);
  const subscribe = (notify: () => void) => {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  };
  const link: Connection = {
    ...connectionFor(new ResourcePeer()), receive,
    route: () => route, snapshot: () => route ? 'connected' : 'connecting',
    viaSite: () => route?.transport === 'wss',
    subscribe, subscribeRoute: subscribe,
  };
  render(<PeerDownloads><PeerStatus/><SaveButton/></PeerDownloads>, {
    overrides:Layer.succeed(ResourceLink, link),
  });
  select({transport:'webrtc', network:'lan'});
  expect(screen.getByRole('button', {name:'已连接一体机 · 局域网直连'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', {name:'下载'}));
  expect(await screen.findByTitle('下载通道')).toHaveTextContent('局域网直连');
  select({transport:'webrtc'});
  expect(screen.getByTitle('下载通道')).toHaveTextContent('WebRTC 直连');
  select();
  expect(screen.queryByTitle('下载通道')).toBeNull();
  select({transport:'wss'});
  expect(screen.getByTitle('下载通道')).toHaveTextContent('网站转发');
  expect(receive).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', {name:'取消下载'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('button', {name:'已通过网站转发 · 点击重试直连'})).toBeInTheDocument();
});

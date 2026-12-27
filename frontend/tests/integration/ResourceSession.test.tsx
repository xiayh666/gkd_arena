import {StrictMode, useLayoutEffect} from 'react';
import {act, cleanup, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {browserSite} from '@/accounts/browserSession';
import type {Member} from '@/accounts/identity';
import {workspaceLayer} from '@/application/workspace';
import {openLibrary} from '@/downloads/access';
import {BrowserIndex} from '@/downloads/browserIndex';
import {DownloadService, type DownloadPort} from '@/downloads/library';
import {ResourcePeer} from '@/downloads/peer';
import {SiteConnection} from '@/downloads/siteChannel';
import {AuthorizedApplication, SiteApplication, useServices} from '@/ui/Application';
import {useQuery} from '@/ui/useQuery';

vi.mock('@/downloads/storage', () => ({
  BrowserFiles:class { async keys() { return []; } },
}));

const data = new TextEncoder().encode(JSON.stringify([{
  id:'demo', category:'设备', name:'Device', version:'1', files:[],
}]));
const hash = bytesToHex(sha256(data));
const user: Member = {
  id:67, username:'reader', access:'download', owner:false, disabled:false, revision:1, created:0, lastLogin:0,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem('arena-model-index-v1.' + user.id);
});

test('StrictMode and workspace replacement keep the account prefetch and isolate download queues', async () => {
  const requests: {signal: AbortSignal; complete: () => void}[] = [];
  vi.spyOn(ResourcePeer.prototype, 'connect').mockResolvedValue(new SiteConnection());
  const load = vi.spyOn(ResourcePeer.prototype, 'buffer').mockImplementation((_path, options) =>
    new Promise<ArrayBuffer>(resolve => {
      requests.push({signal:options!.signal!, complete:() => resolve(data.buffer)});
    }));
  const site = browserSite({user, peer:{index:hash, stun:'', previews:''}});
  const owners = new Map<string, {library: DownloadPort; index: BrowserIndex['Service']}>();
  function View({name}: {name: string}) {
    const app = useServices();
    useLayoutEffect(() => {
      owners.set(name, {library:app.read(DownloadService), index:app.read(BrowserIndex)});
    }, [name, app]);
    const query = useQuery(name, () => openLibrary(user, hash));
    return <output>{name + '-' + query.status}</output>;
  }
  const tree = (name: string) => <StrictMode><SiteApplication layer={site}>
    <AuthorizedApplication key={name} layer={workspaceLayer}><View name={name}/></AuthorizedApplication>
  </SiteApplication></StrictMode>;
  const page = render(tree('first'));
  await screen.findByText('first-pending');
  const live = () => requests.filter(request => !request.signal.aborted);
  await waitFor(() => expect(live()).toHaveLength(1));
  const active = live()[0];
  const count = load.mock.calls.length;
  page.rerender(tree('next'));
  await screen.findByText('next-pending');
  expect(owners.get('next')!.index).toBe(owners.get('first')!.index);
  expect(owners.get('next')!.library).not.toBe(owners.get('first')!.library);
  expect(active.signal.aborted).toBe(false);
  await act(async () => active.complete());
  await screen.findByText('next-success');
  expect(owners.get('next')!.library.readyFor(user.id)).toBe(true);
  expect(owners.get('first')!.library.enabled).toBe(false);
  expect(load).toHaveBeenCalledTimes(count);
});

import {afterEach, expect, test, vi} from 'vitest';
import {ResourcePeer, type PeerConfig} from '@/downloads/peer';
import {SiteConnection} from '@/downloads/siteChannel';

const legacy = {stun:'stun:example.test:3478', previews:'', fallback:'wss'} as const;
const current = {...legacy, hostFirst:'v1'} as const;
const mapped = 'a=candidate:2 1 udp 1 192.0.2.4 5000 typ srflx raddr 10.1.2.3 rport 4567';
const offer = ['v=0', 'a=candidate:1 1 udp 1 10.1.2.3 4567 typ host', mapped, ''].join('\r\n');
const answer = () => Response.json({type:'answer', sdp:'remote'});

class Peer extends EventTarget {
  connectionState = 'connected';
  onconnectionstatechange?: () => void;
  iceGatheringState = 'complete';
  localDescription = {sdp:offer};
  ready = {readyState:'open', send:vi.fn(), close:vi.fn()};
  createDataChannel = vi.fn(() => this.ready);
  createOffer = async () => this.localDescription;
  setLocalDescription = async () => {};
  setRemoteDescription = vi.fn(async () => {});
  close = vi.fn();
  constructor(readonly options: RTCConfiguration) { super(); }
}

function setup(config: PeerConfig = current, prepare?: (peer: Peer, index: number) => void) {
  const peers: Peer[] = [];
  const events: string[] = [];
  vi.stubGlobal('RTCPeerConnection', class extends Peer {
    constructor(options: RTCConfiguration) {
      super(options);
      events.push('create');
      this.close.mockImplementation(() => { events.push('close'); });
      prepare?.(this, peers.length);
      peers.push(this);
    }
  });
  const request = vi.fn(async (_path: string, _init: RequestInit) => answer());
  vi.stubGlobal('fetch', request);
  const body = (index: number) => JSON.parse(String(request.mock.calls[index][1].body));
  const client = new ResourcePeer();
  client.configure(1, config);
  return {client, peers, request, body, events};
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('host-only signaling skips unfinished gathering and publishes no candidate', async () => {
  vi.useFakeTimers();
  const {client, peers, request, body} = setup(current, pc => { pc.iceGatheringState = 'gathering'; });
  const pending = client.connect();
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledOnce();
  expect(body(0)).toEqual({sdp:'v=0\r\n', hostOnly:true});
  expect(peers[0].options.iceServers).toEqual([]);
  expect(await pending).toBe(peers[0]);
  expect(peers[0].ready.send).toHaveBeenCalledWith('ok');
  expect(client.route()).toEqual({transport:'webrtc'});
  client.close();
});

test('legacy gateways receive a single ordinary offer and policy changes keep the live peer', async () => {
  const {client, peers, request, body} = setup(legacy);
  const link = await client.connect();
  expect(peers[0].options.iceServers).toEqual([{urls:legacy.stun}]);
  expect(body(0)).toEqual({sdp:'v=0\r\n' + mapped.replace('10.1.2.3 rport 4567', '0.0.0.0 rport 0') + '\r\n'});
  client.configure(1, current);
  expect(await client.connect()).toBe(link);
  expect(request).toHaveBeenCalledOnce();
  client.close();
});

test('the host window starts after signaling and the full pass has time for both gathers', async () => {
  vi.useFakeTimers();
  const {client, peers, request, body, events} = setup(current, (peer, index) => {
    peer.iceGatheringState = 'gathering';
    if (!index) peer.ready.readyState = 'connecting';
  });
  const delayed = (ms: number) => () => new Promise<Response>(resolve => setTimeout(() => resolve(answer()), ms));
  request.mockImplementationOnce(delayed(3500)).mockImplementationOnce(delayed(4000));
  const pending = client.connect();
  expect(client.connect()).toBe(pending);
  await vi.advanceTimersByTimeAsync(4300);
  expect(events).toEqual(['create']);
  await vi.advanceTimersByTimeAsync(700);
  expect(events).toEqual(['create', 'close', 'create']);
  expect(peers[0].ready.close).toHaveBeenCalledOnce();
  expect(peers[1].options.iceServers).toEqual([{urls:current.stun}]);
  expect(request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(6000);
  expect(await pending).toBe(peers[1]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(body(1)).not.toHaveProperty('hostOnly');
  expect(body(1).sdp).not.toContain('10.1.2.3');
  client.close();
});

test('stalled host signaling is aborted before ordinary signaling starts', async () => {
  vi.useFakeTimers();
  const {client, peers, request} = setup();
  request.mockImplementationOnce(() => new Promise<never>(() => {}));
  const pending = client.connect();
  await vi.advanceTimersByTimeAsync(3900);
  expect(request).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(200);
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(await pending).toBe(peers[1]);
  client.close();
});

test('a late host answer cannot be applied to a failed peer', async () => {
  const {client, request, peers} = setup();
  request.mockImplementationOnce(async () => {
    peers[0].connectionState = 'failed';
    peers[0].onconnectionstatechange?.();
    return answer();
  });
  expect(await client.connect()).toBe(peers[1]);
  expect(peers[0].setRemoteDescription).not.toHaveBeenCalled();
  client.close();
});

test.each(['', 'turn:example.test:3478'])('no repeat without a permitted STUN server (%s)', async stun => {
  const {client, request} = setup({...current, stun});
  request.mockResolvedValueOnce(new Response(null, {status:503}));
  expect(await client.connect()).toBeInstanceOf(SiteConnection);
  expect(request).toHaveBeenCalledOnce();
  client.close();
});

test.each([400, 401, 403, 429])('HTTP %i cannot trigger a second offer or site fallback', async code => {
  vi.stubGlobal('window', {dispatchEvent:vi.fn()});
  const {client, request} = setup();
  request.mockResolvedValueOnce(new Response(null, {status:code}));
  await expect(client.connect()).rejects.toMatchObject({code});
  expect(request).toHaveBeenCalledOnce();
  expect(client.viaSite()).toBe(false);
});

test.each(['invalid', 'relay', 'rejected'])('a %s answer is terminal', async kind => {
  const {client, request} = setup(current, pc => {
    if (kind === 'rejected') pc.setRemoteDescription.mockRejectedValue(Error('invalid SDP'));
  });
  if (kind === 'invalid') request.mockResolvedValueOnce(new Response('{'));
  if (kind === 'relay') request.mockResolvedValueOnce(Response.json({type:'answer', sdp:'a=candidate:1 typ relay'}));
  await expect(client.connect()).rejects.toMatchObject({_tag:'ProtocolError'});
  expect(request).toHaveBeenCalledOnce();
  expect(client.viaSite()).toBe(false);
});

test.each(['close', 'account change'])('%s cancels the host attempt and forbids later attempts', async action => {
  vi.useFakeTimers();
  const {client, peers, request} = setup(current, pc => { pc.ready.readyState = 'connecting'; });
  const pending = client.connect();
  await vi.advanceTimersByTimeAsync(10);
  const retired = expect(pending).rejects.toThrow();
  if (action === 'close') client.close();
  else client.configure(2, current);
  await retired;
  await vi.advanceTimersByTimeAsync(5000);
  expect(request).toHaveBeenCalledOnce();
  expect(peers[0].close).toHaveBeenCalledOnce();
  expect(client.snapshot()).toBe('idle');
});

test('an unavailable host can use STUN, while a busy site transfer blocks a further pass', async () => {
  const {client, request, peers} = setup();
  request.mockResolvedValueOnce(new Response(null, {status:503}));
  const direct = await client.connect();
  expect(direct).toBe(peers[1]);
  client.lost(direct);
  const site = await client.connect();
  if (!(site instanceof SiteConnection)) throw Error('expected site fallback');
  client.online(site);
  request.mockResolvedValueOnce(new Response(null, {status:503}));
  const probing = client.retryDirect();
  const release = site.hold();
  expect(await probing).toBe(site);
  expect(request).toHaveBeenCalledTimes(3);
  expect(client.route()).toEqual({transport:'wss'});
  release();
  client.close();
});

test.each(['workspace', 'transport'])('idle %s close waits for demand and tries the LAN again', async first => {
  vi.useFakeTimers();
  const {client, peers, request, body} = setup();
  const direct = await client.connect();
  const disconnected = peers[0].onconnectionstatechange!;
  peers[0].connectionState = 'disconnected';
  vi.advanceTimersByTime(181_000);
  if (first === 'workspace') client.lost(direct);
  else disconnected();
  expect(client.snapshot()).toBe('idle');
  expect(client.viaSite()).toBe(false);
  await vi.advanceTimersByTimeAsync(360_000);
  expect(request).toHaveBeenCalledOnce();
  const next = client.connect();
  expect(client.connect()).toBe(next);
  expect(await next).toBe(peers[1]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(body(1).hostOnly).toBe(true);
  disconnected();
  client.lost(direct);
  expect(client.snapshot()).toBe('connected');
  expect(client.viaSite()).toBe(false);
  client.close();
});

test('a recent workspace request still uses the normal site fallback on loss', async () => {
  vi.useFakeTimers();
  const {client, request} = setup();
  const direct = await client.connect();
  vi.advanceTimersByTime(165_000);
  expect(await client.connect()).toBe(direct);
  vi.advanceTimersByTime(40_000);
  client.lost(direct);
  expect(await client.connect()).toBeInstanceOf(SiteConnection);
  expect(request).toHaveBeenCalledOnce();
  client.close();
});

test('a dormant fallback renegotiates on demand, never during a held transfer', async () => {
  vi.useFakeTimers();
  const {client, request, body, peers} = setup();
  const direct = await client.connect();
  client.lost(direct);
  const site = await client.connect();
  if (!(site instanceof SiteConnection)) throw Error('expected site fallback');
  client.online(site);
  const release = site.hold();
  vi.advanceTimersByTime(190_000);
  expect(await client.connect()).toBe(site);
  expect(request).toHaveBeenCalledOnce();
  release();
  vi.advanceTimersByTime(190_000);
  expect(await client.connect()).toBe(peers[1]);
  expect(site.connectionState).toBe('closed');
  expect(body(1).hostOnly).toBe(true);
  client.close();
});

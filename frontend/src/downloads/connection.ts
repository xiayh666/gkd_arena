import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {fromPromise} from '../core/tasks';
import {ResourcePeer, type PeerConfig, type PeerRoute, type PeerState, type TransferOptions} from './peer';
import type {Link} from './siteChannel';

export type ReadOptions = Omit<TransferOptions, 'signal'>;
export type WriteChunk = (bytes: Uint8Array<ArrayBuffer>) => void;

// One authenticated connection serves independent file and API channels.
// The caller owns its individual read. Abandoning a read must not interrupt
// the negotiation shared by the rest of the workspace.
export interface Connection {
  readonly accountId: number | undefined;
  readonly configure: (user: number, config: PeerConfig) => void;
  readonly snapshot: () => PeerState;
  readonly subscribe: (changed: () => void) => () => void;
  readonly viaSite: () => boolean;
  readonly route: () => PeerRoute | undefined;
  readonly subscribeRoute: (changed: () => void) => () => void;
  readonly openingStep: () => number;
  readonly close: () => void;
  readonly revoke: () => void;
  readonly online: (link: Link) => void;
  readonly lost: (link: Link) => void;
  readonly connect: Effect.Effect<Link, Error>;
  readonly retryDirect: Effect.Effect<Link, Error>;
  readonly bytes: (path: string, options?: ReadOptions) => Effect.Effect<ArrayBuffer, Error>;
  readonly json: (path: string, options?: ReadOptions) => Effect.Effect<unknown, Error>;
  readonly receive: (path: string, write: WriteChunk, options?: ReadOptions) => Effect.Effect<number, Error>;
}

export class ResourceLink extends Context.Service<ResourceLink, Connection>()('arena/ResourceLink') {}

// WebRTC alone does not tell us whether the selected path is local.
const labels = {
  wss: {short:'网站转发', status:'已通过网站转发'},
  webrtc: {short:'WebRTC 直连', status:'已直连一体机 · WebRTC'},
  lan: {short:'局域网直连', status:'已连接一体机 · 局域网直连'},
  tailscale: {short:'Tailscale 直连', status:'已连接一体机 · Tailscale'},
};
export function routeLabels(route: PeerRoute) {
  return labels[route.transport === 'wss' ? 'wss' : route.network ?? 'webrtc'];
}

export function connectionFor(port: ResourcePeer): Connection {
  return {
    get accountId() { return port.accountId; },
    configure: (user, config) => port.configure(user, config),
    snapshot: () => port.snapshot(),
    subscribe: notify => port.subscribe(notify),
    viaSite: () => port.viaSite(),
    route: () => port.route(),
    subscribeRoute: notify => port.subscribeRoute(notify),
    openingStep: () => port.openingStep(),
    close: () => port.close(),
    revoke: () => port.dispose(),
    online: link => port.online(link),
    lost: link => port.lost(link),
    connect: fromPromise(() => port.connect()),
    retryDirect: fromPromise(() => port.retryDirect()),
    bytes: (path, options) => fromPromise(signal => port.buffer(path, {...options, signal})),
    json: (path, options) => fromPromise(signal => port.json<unknown>(path, {...options, signal})),
    receive: (path, write, options) => fromPromise(signal => port.receive(path, write, {...options, signal})),
  };
}

// Scope the native SDK to the platform. A second application, including a
// StrictMode remount, cannot reuse another account's negotiation or channels.
export const resourceLayer = Layer.effect(ResourceLink, Effect.map(
  Effect.acquireRelease(Effect.sync(() => new ResourcePeer()), peer => Effect.sync(() => peer.dispose())),
  connectionFor,
));

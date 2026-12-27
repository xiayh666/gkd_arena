import * as Effect from 'effect/Effect';
import {listen, subscribe} from '../core/lifetime';
import {BrowserIndex} from '../downloads/browserIndex';
import {PosterService} from '../downloads/covers';
import {ResourceLink} from '../downloads/connection';
import {resourceHints} from '../downloads/preload';
import {hosted} from '../downloads/peer';
import * as Layer from 'effect/Layer';
import {AccountGateway} from './gateway';
import {StorageAccess} from '../core/storage';
import {noticesLayer} from '../core/notices';
import {logout, readSession} from './repository';
import type {Session} from './identity';
import {SessionServices, sessionLayer, type SessionHost} from './session';

function sessionWatch(close: () => void, check: () => void, invalidate: () => void) {
  return Effect.gen(function*() {
    yield* listen(window, 'focus', check);
    yield* listen(window, 'arena-session-refresh', check);
    yield* listen(document, 'visibilitychange', check);
    yield* listen(window, 'pageshow', event => { if ((event as PageTransitionEvent).persisted) check(); });
    // Let controls release their input before closing the transport.
    yield* listen(window, 'pagehide', () => queueMicrotask(close));
    yield* subscribe(() => {
      try {
        const channel = new BroadcastChannel('arena-account');
        channel.onmessage = event => { if (event.data?.source !== tabId) invalidate(); };
        return () => channel.close();
      } catch {
        return () => {}; // Focus and visibility still cover restricted browsers.
      }
    });
  });
}

// A tab that has already refreshed after login must not start the same
// session request again when its own broadcast is delivered.
const tabId = Math.random().toString(36).slice(2);
function announceSessionChange() {
  try {
    const channel = new BroadcastChannel('arena-account');
    channel.postMessage({ type: 'refresh', source: tabId });
    channel.close();
  } catch {
    /* The focus and visibility listeners also resync the session. */
  }
}

const browserGateway = Layer.effect(AccountGateway, Effect.map(ResourceLink, (link): AccountGateway['Service'] => ({
  send: (path, init) => fetch(path, init),
  invalidate: () => { window.dispatchEvent(new Event('arena-session-refresh')); },
  announce: announceSessionChange,
  passwordChanged() {
    link.close();
    announceSessionChange();
  },
})));

export const browserPlatform = Layer.provideMerge(Layer.mergeAll(
  browserGateway, noticesLayer,
  Layer.succeed(StorageAccess, {device: () => localStorage, tab: () => sessionStorage}),
), resourceHints);

export function browserSite(initial?: Session) {
  const host = Layer.effect(SessionServices, Effect.gen(function*() {
    const gateway = yield* AccountGateway;
    const link = yield* ResourceLink;
    const index = yield* BrowserIndex;
    const posters = yield* PosterService;
    const warm: SessionHost['warm'] = ({user, peer:config}, preconnect) => Effect.gen(function*() {
      if (!user || user.disabled || user.access === 'pending' || !config) return;
      link.configure(user.id, config);
      if (hosted) yield* posters.prepare(user.id, config);
      const queue = [];
      if (config.index) queue.push(Effect.ignore(index.read(user.id, config.index)));
      const section = location.pathname.split('/')[1]?.toLowerCase();
      if (preconnect && user.access === 'workspace' && !['users', 'resources', 'settings'].includes(section))
        queue.push(Effect.ignore(link.connect));
      // Both hints are optional. Admission joins the same manifest fiber.
      yield* Effect.all(queue, {concurrency:'unbounded', discard:true});
    });
    return {
      initial, read:Effect.provideService(readSession, AccountGateway, gateway),
      logout:Effect.provideService(logout, AccountGateway, gateway),
      warm, announce:gateway.announce, visible:() => !document.hidden,
      clear() {
        index.cancel();
        posters.clear();
        link.revoke();
      },
      watch:(check, invalidate) => sessionWatch(link.close, check, invalidate),
      replace:authenticated => location.replace(authenticated
        ? (['/login', '/register'].includes(location.pathname) ? '/' : location.href)
        : '/login'),
    } satisfies SessionHost;
  }));
  return Layer.provideMerge(Layer.provide(sessionLayer, host), browserPlatform);
}

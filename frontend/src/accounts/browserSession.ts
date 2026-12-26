import * as Effect from 'effect/Effect';
import {listen, subscribe} from '../core/lifetime';
import {fromPromise} from '../core/tasks';
import {cancelIndex, loadIndex} from '../downloads/browserIndex';
import {clearCovers, prepareCovers} from '../downloads/covers';
import {peer} from '../downloads/peer';
import {announceSessionChange, changePassword, logout, readSession, tabId} from './repository';
import type {Session} from './identity';
import type {SessionHost} from './session';

function clearSession() {
  cancelIndex();
  clearCovers();
  peer.close();
}

function warmSession({user, peer: config}: Session, warm: boolean) {
  return Effect.gen(function*() {
    if (!user || user.access === 'pending' || !config) return;
    peer.configure(user.id, config);
    prepareCovers(user.id, config);
    const hash = config.index;
    const queue = [];
    if (hash) queue.push(Effect.ignore(fromPromise(() => loadIndex(user.id, hash))));
    if (warm && user.access === 'workspace' && !['/users', '/resources'].includes(location.pathname))
      queue.push(Effect.ignore(fromPromise(() => peer.connect())));
    // These are optional hints. The workspace joins the same index read.
    yield* Effect.all(queue, {concurrency: 'unbounded', discard: true});
  });
}

function sessionWatch(check: () => void, invalidate: () => void) {
  return Effect.gen(function*() {
    yield* listen(window, 'focus', check);
    yield* listen(window, 'arena-session-refresh', check);
    yield* listen(document, 'visibilitychange', check);
    yield* listen(window, 'pageshow', event => { if ((event as PageTransitionEvent).persisted) check(); });
    // Let controls release their input before closing the transport.
    yield* listen(window, 'pagehide', () => queueMicrotask(() => peer.close()));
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

export const browserSession = (initial?: Session): SessionHost => ({
  initial, read: readSession, logout, warm: warmSession, clear: clearSession,
  announce: announceSessionChange, visible: () => !document.hidden, watch: sessionWatch,
  replace: authenticated => location.replace(authenticated
    ? (['/login', '/register'].includes(location.pathname) ? '/' : location.href)
    : '/login'),
});

export const updatePassword = (current: string, password: string) =>
  Effect.tap(changePassword(current, password), () => Effect.sync(() => {
    peer.close();
    announceSessionChange();
  }));

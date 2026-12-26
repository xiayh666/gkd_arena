import * as Effect from 'effect/Effect';
import {listen, subscribe} from '../core/lifetime';
import {fromPromise, poll} from '../core/tasks';
import {cancelIndex, loadIndex} from '../downloads/browserIndex';
import {clearCovers, prepareCovers} from '../downloads/covers';
import {peer} from '../downloads/peer';
import {tabId, type Session} from './account';

export function transition(previous: Session | undefined, next: Session) {
  // A protected workspace may hold private media. Tear down the document
  // before showing another identity or a changed set of permissions.
  if (previous?.user && (previous.user.id !== next.user?.id ||
    (previous.user.access !== 'pending' && previous.user.access !== next.user?.access))) return 'replace';
  if (previous && previous.user?.id === next.user?.id &&
      previous.user?.access === next.user?.access &&
      previous.user?.revision === next.user?.revision &&
      previous.pending === next.pending &&
      previous.peer?.previews === next.peer?.previews &&
      previous.peer?.stun === next.peer?.stun &&
      previous.peer?.fallback === next.peer?.fallback &&
      previous.peer?.index === next.peer?.index) return 'same';
  return 'admit';
}

export function clearSession() {
  cancelIndex();
  clearCovers();
  peer.close();
}

export function warmSession({user, peer: config}: Session, warm: boolean) {
  if (!user || user.access === 'pending' || !config) return;
  peer.configure(user.id, config);
  prepareCovers(user.id, config);
  const hash = config.index;
  const queue = [];
  if (hash) queue.push(Effect.ignore(fromPromise(() => loadIndex(user.id, hash))));
  if (warm && user.access === 'workspace' && !['/users', '/resources'].includes(location.pathname))
    queue.push(Effect.ignore(fromPromise(() => peer.connect())));
  // These are optional hints. The workspace joins the same index read.
  Effect.runFork(Effect.all(queue, {concurrency: 'unbounded', discard: true}));
}

export function sessionWatch(check: () => void, invalidate: () => void, interval: number) {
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
    yield* Effect.delay(poll(Effect.sync(check), interval), interval);
  });
}

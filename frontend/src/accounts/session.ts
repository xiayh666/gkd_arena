import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as Scope from 'effect/Scope';
import * as Exit from 'effect/Exit';
import type {Lifetime} from '../core/application';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type {Session} from './identity';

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
      previous.peer?.hostFirst === next.peer?.hostFirst &&
      previous.peer?.index === next.peer?.index) return 'same';
  return 'admit';
}


export interface SessionHost {
  readonly initial?: Session;
  readonly read: Effect.Effect<Session, Error>;
  readonly logout: Effect.Effect<void, Error>;
  readonly warm: (session: Session, preconnect: boolean) => Effect.Effect<void>;
  readonly clear: () => void;
  readonly announce: () => void;
  readonly replace: (authenticated: boolean) => void;
  readonly visible: () => boolean;
  readonly watch: (check: () => void, invalidate: () => void) => Effect.Effect<void, never, Scope.Scope>;
}
export class SessionServices extends Context.Service<SessionServices, SessionHost>()('arena/SessionServices') {}

export interface SessionState {
  session?: Session;
  failed: boolean;
}

const makeSession = Effect.gen(function*() {
  const host = yield* SessionServices;
  const state = yield* SubscriptionRef.make<SessionState>({session: host.initial, failed: false});
  const current = () => SubscriptionRef.getUnsafe(state).session;
  const reads = yield* FiberHandle.make<void, Error>();
  const check = yield* FiberHandle.runtime(reads)();
  const preparation = yield* FiberHandle.make<void, never>();
  const warm = yield* FiberHandle.runtime(preparation)();
  let replacing = false;
  const admission = yield* Scope.fork(yield* Effect.scope);
  // Tie private work to both its view and the authorized account. Revocation
  // awaits its finalizers independently of rendering or document navigation.
  const authorized: Lifetime = work => Effect.suspend(() => {
    const user = current()?.user;
    if (replacing || !user || user.disabled || user.access === 'pending') return Effect.interrupt;
    return Effect.acquireUseRelease(
      // Register the child with admission before executing it. Even the
      // first synchronous command may revoke its own workspace.
      Effect.forkIn(work, admission),
      fiber => Fiber.join(fiber),
      fiber => Fiber.interrupt(fiber),
    );
  });

  // Navigation can be delayed or blocked. Revoke the old workspace locally
  // before requesting a new document, even when the check is interrupted.
  const leave = (authenticated: boolean, localLogout: boolean) => Effect.uninterruptible(Effect.gen(function*() {
    if (replacing) return;
    replacing = true;
    yield* SubscriptionRef.set(state, {failed: false});
    // A server-side revocation is itself running in the reads handle.
    if (localLogout) yield* FiberHandle.clear(reads);
    yield* Scope.close(admission, Exit.void);
    yield* FiberHandle.clear(preparation);
    host.clear();
    if (localLogout) host.announce();
    host.replace(authenticated);
  }));

  const admit = (value: Session) => Effect.gen(function*() {
    if (replacing) return;
    const previous = current();
    switch (transition(previous, value)) {
      case 'replace':
        return yield* leave(!!value.user, false);
      case 'same':
        return;
      case 'admit':
        warm(host.warm(value, !previous?.user));
        yield* SubscriptionRef.set(state, {session: value, failed: false});
    }
  });
  const read = host.read.pipe(
    Effect.flatMap(admit),
    Effect.tapError(() => current() ? Effect.void : SubscriptionRef.set(state, {failed: true})),
  );
  const background = (force = false) => {
    if (!replacing && (force || host.visible())) check(Effect.ignore(read), {onlyIfMissing: !force});
  };
  if (host.initial) warm(host.warm(host.initial, true));
  else background(true);
  yield* host.watch(() => background(), () => background(true));
  yield* Effect.forkScoped(Effect.forever(Effect.gen(function*() {
    yield* Effect.sleep(current()?.user?.access === 'pending' ? 6000 : 15000);
    background();
  })));

  // A newer admission supersedes an older check. Its caller must not turn
  // the resulting interruption into a network error.
  const refresh = Effect.fn('Session.refresh')(function*(received?: Session) {
    if (replacing) return;
    const result = yield* Fiber.await(check(received ? admit(received) : read));
    if (result._tag === 'Failure' && !Cause.hasInterruptsOnly(result.cause))
      return yield* Effect.failCause(result.cause);
  });
  // Concurrent clicks share one request. A failed attempt can be retried immediately.
  // The caller can be inside admission. Run the actual logout in the
  // site scope so closing admission never waits on its own finalizer.
  const runAtSite = yield* FiberSet.makeRuntime();
  const logout = yield* Effect.cachedWithTTL(Effect.gen(function*() {
    if (replacing) return;
    yield* host.logout;
    yield* leave(false, true);
  }), 0);
  const signOut = Effect.suspend(() => Fiber.join(runAtSite(logout)));
  return {changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), refresh, signOut, authorized};
});

export class Sessions extends Context.Service<Sessions, Effect.Success<typeof makeSession>>()('arena/Sessions') {}
export const sessionLayer = Layer.effect(Sessions, makeSession);

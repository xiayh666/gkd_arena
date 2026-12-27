import * as Cause from 'effect/Cause';
import {afterEach, expect, test, vi} from 'vitest';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {accountTask as request} from '@/accounts/repository';
import {browserPlatform} from '@/accounts/browserSession';

const accountTask = (...args: Parameters<typeof request>) => Effect.provide(request(...args), browserPlatform);
import {isSession, type Member} from '@/accounts/identity';
import {fromPromise, run} from '@/core/tasks';
import {Sessions, SessionServices, sessionLayer, transition, type SessionHost} from '@/accounts/session';

const user: Member = {
  id: 2, username: 'reader', owner: false, access: 'workspace', disabled: false,
  created: 0, lastLogin: 0, revision: 1,
};
afterEach(() => vi.unstubAllGlobals());

test('changing identity or leaving a protected role invalidates the entire document', () => {
  expect(transition({user}, {user: null})).toBe('replace');
  expect(transition({user}, {user: {...user, id: 3}})).toBe('replace');
  expect(transition({user}, {user: {...user, access: 'view'}})).toBe('replace');
  expect(transition({user: {...user, access: 'pending'}}, {user})).toBe('admit');
  expect(transition({user}, {user})).toBe('same');
  expect(transition({user}, {user, pending: 4})).toBe('admit');
});

test('host-first negotiation is an optional versioned session capability', () => {
  const legacy = {user, peer:{stun:'stun:example.test:3478', previews:''}};
  const current = {user, peer:{...legacy.peer, hostFirst:'v1' as const}};
  expect(isSession(legacy)).toBe(true);
  expect(isSession(current)).toBe(true);
  expect(isSession({user, peer:{...legacy.peer, hostFirst:true}})).toBe(false);
  expect(transition(legacy, current)).toBe('admit');
  expect(transition(current, current)).toBe('same');
  expect(transition(current, legacy)).toBe('admit');
});

test('unauthorized account responses preserve their status and only invalidate sessions outside login', async () => {
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', {dispatchEvent});
  vi.stubGlobal('fetch', async () => Response.json({message:'unauthorized'}, {status:401}));
  await expect(run(accountTask('login', {method:'POST'}))).rejects.toMatchObject({status:401});
  expect(dispatchEvent).not.toHaveBeenCalled();
  await expect(run(accountTask('members'))).rejects.toMatchObject({status:401, message:'unauthorized'});
  expect(dispatchEvent).toHaveBeenCalledOnce();
});

test('a pre-canceled request never sends a login or logout', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  const signal = AbortSignal.abort();
  await expect(run(accountTask('logout', {method:'POST'}), signal)).rejects.toMatchObject({name:'AbortError'});
  expect(send).not.toHaveBeenCalled();
});

test('the session boundary rejects incomplete, disabled and unrecognized identities', () => {
  expect(isSession({user: {id: 2, access: 'workspace'}})).toBe(false);
  expect(isSession({user: {...user, disabled: true}})).toBe(false);
  expect(isSession({user: {...user, access: 'admin'}})).toBe(false);
  expect(isSession({user: null})).toBe(true);
});

test('admission cancels an old check and sign-out retires the workspace before redirecting', async () => {
  const events: string[] = [];
  let old!: AbortSignal;
  const host: SessionHost = {
    read: fromPromise(signal => {
      old = signal;
      return new Promise<never>(() => {});
    }),
    logout: Effect.void,
    visible: () => true,
    warm: () => Effect.sync(() => { events.push('warm'); }),
    clear: () => events.push('clear'), announce: () => events.push('broadcast'),
    replace: authenticated => events.push(authenticated ? 'workspace' : 'login'),
    watch: () => Effect.addFinalizer(() => Effect.sync(() => { events.push('unsubscribe'); })),
  };
  const runtime = ManagedRuntime.make(Layer.provide(sessionLayer, Layer.succeed(SessionServices, host)));
  try {
    const controller = await runtime.runPromise(Sessions);
    expect(old.aborted).toBe(false);
    await runtime.runPromise(controller.refresh({user}));
    expect(old.aborted).toBe(true);
    expect((await runtime.runPromise(controller.snapshot)).session).toEqual({user});
    await runtime.runPromise(controller.signOut);
    await runtime.runPromise(controller.refresh({user}));
    expect((await runtime.runPromise(controller.snapshot)).session).toBeUndefined();
    expect(events).toEqual(['warm', 'clear', 'broadcast', 'login']);
  } finally {
    await runtime.dispose();
  }
  expect(events.at(-1)).toBe('unsubscribe');
});

function signedIn(logout: SessionHost['logout']) {
  const host: SessionHost = {
    initial: {user}, read: Effect.succeed({user}), logout, visible: () => false,
    warm: vi.fn(() => Effect.void), clear: vi.fn(), announce: vi.fn(), replace: vi.fn(),
    watch: () => Effect.void,
  };
  return {host, runtime: ManagedRuntime.make(Layer.provide(sessionLayer, Layer.succeed(SessionServices, host)))};
}

test('a role downgrade retires the previous session even if navigation is blocked', async () => {
  const {host, runtime} = signedIn(Effect.void);
  try {
    const controller = await runtime.runPromise(Sessions);
    await runtime.runPromise(controller.refresh({user: {...user, access: 'view'}}));
    await runtime.runPromise(controller.refresh({user}));
    expect((await runtime.runPromise(controller.snapshot)).session).toBeUndefined();
    expect(host.warm).toHaveBeenCalledOnce();
    expect(host.clear).toHaveBeenCalledOnce();
    expect(host.announce).not.toHaveBeenCalled();
    expect(host.replace).toHaveBeenCalledExactlyOnceWith(true);
  } finally {
    await runtime.dispose();
  }
});

test('concurrent sign-outs share a request and a failed logout permits an explicit retry', async () => {
  let finish!: () => void;
  const send = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  send.mockRejectedValueOnce(Error('offline'));
  const {host, runtime} = signedIn(fromPromise(send));
  try {
    const controller = await runtime.runPromise(Sessions);
    await expect(runtime.runPromise(controller.signOut)).rejects.toThrow('offline');
    expect((await runtime.runPromise(controller.snapshot)).session).toEqual({user});
    const first = runtime.runPromise(controller.signOut);
    const second = runtime.runPromise(controller.signOut);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    finish();
    await Promise.all([first, second]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(host.clear).toHaveBeenCalledOnce();
    expect(host.announce).toHaveBeenCalledOnce();
    expect(host.replace).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    await runtime.dispose();
  }
});

test('revocation interrupts the entire private scope and waits for cleanup before closing the connection', async () => {
  const {host, runtime} = signedIn(Effect.void);
  const events: string[] = [];
  vi.mocked(host.clear).mockImplementation(() => { events.push('disconnect'); });
  try {
    const session = await runtime.runPromise(Sessions);
    const job = session.authorized(Effect.gen(function*() {
      events.push('mount');
      yield* Effect.ensuring(Effect.never, Effect.gen(function*() {
        yield* Effect.yieldNow;
        events.push('close devices');
      }));
    }));
    const running = runtime.runPromiseExit(job);
    await vi.waitFor(() => expect(events).toEqual(['mount']));
    await runtime.runPromise(session.signOut);
    expect((await running)._tag).toBe('Failure');
    expect(events).toEqual(['mount', 'close devices', 'disconnect']);
    expect((await runtime.runPromiseExit(job))._tag).toBe('Failure');
    expect(events).toHaveLength(3);
  } finally { await runtime.dispose(); }
});

test('signing out inside the workspace can finish after that workspace has been interrupted', async () => {
  const {host, runtime} = signedIn(Effect.void);
  const events: string[] = [];
  vi.mocked(host.clear).mockImplementation(() => { events.push('clear'); });
  vi.mocked(host.replace).mockImplementation(() => { events.push('redirect'); });
  try {
    const session = await runtime.runPromise(Sessions);
    const exit = await runtime.runPromiseExit(session.authorized(Effect.ensuring(
      Effect.orDie(session.signOut), Effect.sync(() => { events.push('release'); }),
    )));
    expect(exit._tag === 'Failure' && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    await vi.waitFor(() => expect(events).toEqual(['release', 'clear', 'redirect']));
  } finally { await runtime.dispose(); }
});

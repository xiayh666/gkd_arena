import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';

export const asError = (reason: unknown): Error =>
  reason instanceof Error ? reason : new Error(String(reason), {cause: reason});

// Only convert at an I/O boundary. React, Promise consumers and SDKs keep
// their existing error objects (including status codes and DOMException).
export function fromPromise<A>(read: (signal: AbortSignal) => PromiseLike<A>) {
  return Effect.tryPromise({try: read, catch: asError});
}

export function attempt<A>(read: () => A) {
  return Effect.try({try: read, catch: asError});
}

export function run<A, E>(task: Effect.Effect<A, E>, signal?: AbortSignal): Promise<A> {
  if (!signal) return Effect.runPromise(task);
  if (signal.aborted) return Promise.reject(signal.reason);
  return Effect.runPromiseExit(task, {signal}).then(exit => {
    if (exit._tag === 'Success') return exit.value;
    if (signal.aborted && Cause.hasInterruptsOnly(exit.cause)) throw signal.reason;
    throw Cause.squash(exit.cause);
  });
}

// React effects return this disposer directly. Interruptions are lifecycle
// events, so unmounting or superseding a task never produces an error toast.
export function observe<A, E>(task: Effect.Effect<A, E>, handlers: {
  success: (value: A) => void;
  failure: (error: Error) => void;
}): () => void {
  return Effect.runCallback(task, {
    onExit(exit) {
      if (exit._tag === 'Success') handlers.success(exit.value);
      else if (!Cause.hasInterruptsOnly(exit.cause)) handlers.failure(asError(Cause.squash(exit.cause)));
    },
  });
}

// Decode and attach in the same cancellable operation. A renderer can fail
// synchronously even after its input has been loaded successfully.
export function consume<A, E>(task: Effect.Effect<A, E>, attach: (value: A) => void, failure: (error: Error) => void) {
  return observe(Effect.flatMap(task, value => attempt(() => attach(value))), {success: () => {}, failure});
}

// Wait between completed reads. Updates may run slowly without overlapping.
// Failures must be dealt with at the call site before choosing to repeat.
export function poll<A, R>(task: Effect.Effect<A, never, R>, milliseconds: number) {
  return Effect.repeat(task, Schedule.spaced(milliseconds));
}

export function withDeadline<A, E, R>(task: Effect.Effect<A, E, R>, ms: number) {
  return Effect.timeoutOrElse(task, {
    duration: ms,
    orElse: () => Effect.fail(new DOMException('请求超时', 'TimeoutError')),
  });
}

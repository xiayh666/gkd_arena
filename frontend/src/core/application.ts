import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type * as Fiber from 'effect/Fiber';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import {asError, attempt} from './tasks';

export type Observer<A> = {success(value: A): void; failure(error: Error): void};
// A host can restrict the lifetime of an entire child, including acquisition.
export type Lifetime = <R>(work: Effect.Effect<void, never, R>) => Effect.Effect<void, never, R>;
export type Execute<R> = <A, E>(
  task: Effect.Effect<A, E, R>, options?: Effect.RunOptions,
) => Promise<Exit.Exit<A, E>>;

// The only imperative boundary needed by a view or another event source.
// The environment is fixed by the entry point, including in headless hosts.
export interface Application<R> {
  readonly read: <I extends R, A>(key: Context.Key<I, A>) => A;
  readonly access: <A>(read: Effect.Effect<A, never, R>) => A | undefined;
  readonly execute: Execute<R>;
  readonly observe: <A, E>(task: Effect.Effect<A, E, R>, observer: Observer<A>) => () => void;
  readonly consume: <A, E>(task: Effect.Effect<A, E, R>, attach: (value: A) => void,
    failure: (error: Error) => void) => () => void;
  readonly dispatch: (task: Effect.Effect<void, never, R>) => void;
  readonly mount: <A>(layer: Layer.Layer<A, never, R>, ready: (app: Application<R | A>) => void, lifetime?: Lifetime) => () => void;
}

function supervise<A, E>(fiber: Fiber.Fiber<A, E>, observer: Observer<A>, defect: (error: Error) => void) {
  let live = true;
  fiber.addObserver(exit => {
    if (exit._tag === 'Failure' && Cause.hasDies(exit.cause)) {
      defect(asError(Cause.squash(exit.cause)));
    } else if (live) {
      try {
        if (exit._tag === 'Success') observer.success(exit.value);
        else if (!Cause.hasInterruptsOnly(exit.cause)) observer.failure(asError(Cause.squash(exit.cause)));
      } catch (error) { defect(asError(error)); }
    }
  });
  return () => {
    live = false;
    fiber.interruptUnsafe();
  };
}

// The set closes before the enclosing layer. A child scope can therefore
// finish its own finalizers while its parent's services are still available.
function serve<R>(ready: (app: Application<R>) => void, defect: (error: Error) => void) {
  return Effect.scoped(Effect.gen(function*() {
    const context = yield* Effect.context<R>();
    const run = yield* FiberSet.makeRuntime<R>();
    let active = true;
    yield* Effect.addFinalizer(() => Effect.sync(() => { active = false; }));
    const watch = {success: () => {}, failure: defect};
    const app: Application<R> = {
      read: key => Context.get(context, key),
      access: task => {
        if (!active) return;
        const fiber = run(task);
        const exit = fiber.pollUnsafe();
        if (!exit) {
          fiber.interruptUnsafe();
          defect(Error('同步读取不能等待异步任务'));
        } else if (exit._tag === 'Success') return exit.value;
        else if (!Cause.hasInterruptsOnly(exit.cause)) defect(asError(Cause.squash(exit.cause)));
      },
      execute: (task, options) => new Promise(resolve => {
        if (options?.signal?.aborted) {
          resolve(Exit.interrupt());
          return;
        }
        run(task, options).addObserver(exit => {
          resolve(exit);
          if (exit._tag === 'Failure' && Cause.hasDies(exit.cause)) defect(asError(Cause.squash(exit.cause)));
        });
      }),
      observe: (task, observer) => supervise(run(task), observer, defect),
      consume: (task, attach, failure) => app.observe(
        Effect.flatMap(task, value => attempt(() => attach(value))), {success: () => {}, failure},
      ),
      dispatch: task => { supervise(run(task), watch, defect); },
      // Layers describe the additional services, not a second application.
      // Only their local resources are released when the selection changes.
      mount: (layer, attach, lifetime = task => task) => {
        const child = Effect.scoped(Effect.gen(function*() {
          const additional = yield* Layer.build(layer);
          yield* Effect.provideContext(serve(attach, defect), Context.merge(context, additional));
        }));
        return supervise(run(lifetime(child)), watch, defect);
      },
    };
    ready(app);
    yield* Effect.never;
  }));
}

// One runtime per application. Nothing is acquired on import or during render.
// The disposer is awaitable by tests, command-line hosts and embedding code.
export function launch<R>(
  layer: Layer.Layer<R>, ready: (app: Application<R>) => void, defect: (error: Error) => void,
) {
  const runtime = ManagedRuntime.make(layer);
  runtime.runCallback(serve(ready, defect), {
    onExit: exit => {
      if (exit._tag === 'Failure' && !Cause.hasInterruptsOnly(exit.cause)) defect(asError(Cause.squash(exit.cause)));
    },
  });
  return runtime.dispose;
}

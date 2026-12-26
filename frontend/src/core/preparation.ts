import * as Effect from 'effect/Effect';
import * as Deferred from 'effect/Deferred';
import type * as Scope from 'effect/Scope';
import {asError, attempt, fromPromise, run} from './tasks';

type Step<T, R = never> = Effect.Effect<T, Error, R | Scope.Scope>;

/** A plan is inert. Resources may hold leases until the caller closes its scope. */
export interface Resource<T, R = never> {
  readonly dependencies: readonly Resource<unknown, R>[];
  readonly evaluate: (...inputs: unknown[]) => Step<T, R>;
}

export function task<T, R = never>(effect: Step<T, R>): Resource<T, Exclude<R, Scope.Scope>>;
export function task<T, R>(effect: Step<T, R>): Resource<T, R> {
  return {dependencies: [], evaluate: () => effect};
}

type Nodes = readonly Resource<unknown, unknown>[];
type Requirements<Steps extends Nodes> = Steps[number] extends Resource<unknown, infer R> ? R : never;
type Inputs<Steps extends Nodes> = {
  -readonly [K in keyof Steps]: Steps[K] extends Resource<infer Value, unknown> ? Value : never;
};

export function afterTask<const Steps extends Nodes, Output, R = never>(
  dependencies: Steps,
  build: (...inputs: Inputs<Steps>) => Step<Output, R>,
): Resource<Output, Requirements<Steps> | Exclude<R, Scope.Scope>>;
export function afterTask<const Steps extends Nodes, Output, R>(
  dependencies: Steps,
  build: (...inputs: Inputs<Steps>) => Step<Output, R>,
): Resource<Output, Requirements<Steps> | R> {
  return {dependencies: dependencies as readonly Resource<unknown, Requirements<Steps>>[], evaluate: (...inputs) => build(...inputs as Inputs<Steps>)};
}

// At a browser boundary the signal belongs to the entire use of the resource,
// even if the SDK returns before it has finished its background work.
function browserTask<T>(load: (signal: AbortSignal) => T | Promise<T>): Step<T> {
  return Effect.gen(function*() {
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      handle => Effect.sync(() => handle.abort()),
    );
    return yield* fromPromise(() => Promise.resolve(load(controller.signal)));
  });
}

export function resource<T>(load: (signal: AbortSignal) => T | Promise<T>): Resource<T> {
  return task(browserTask(load));
}

export function after<const Steps extends Nodes, Output>(
  dependencies: Steps,
  load: (signal: AbortSignal, ...inputs: Inputs<Steps>) => Output | Promise<Output>,
): Resource<Output, Requirements<Steps>> {
  return afterTask(dependencies, (...inputs) => browserTask(signal => load(signal, ...inputs)));
}

/** Subscribe only if needed. Recheck after subscription to close the race. */
export function when(check: () => boolean, subscribe: (changed: () => void) => () => void) {
  return task(Effect.gen(function*() {
    if (yield* attempt(check)) return;
    const gate = yield* Deferred.make<void, Error>();
    const changed = () => {
      try {
        if (check()) Deferred.doneUnsafe(gate, Effect.void);
      } catch (error) {
        Deferred.doneUnsafe(gate, Effect.fail(asError(error)));
      }
    };
    yield* Effect.acquireUseRelease(
      attempt(() => subscribe(changed)),
      () => Effect.andThen(Effect.sync(changed), Deferred.await(gate)),
      unsubscribe => Effect.sync(unsubscribe),
    );
  }));
}

/** Validate the entire reachable graph before starting any side effects. */
function order<R>(target: Resource<unknown, R>) {
  const visiting = new Set<Resource<unknown, R>>();
  const sorted = new Set<Resource<unknown, R>>();
  function visit(node: Resource<unknown, R>) {
    if (visiting.has(node)) throw Error('准备任务存在循环依赖');
    if (sorted.has(node)) return;
    visiting.add(node);
    node.dependencies.forEach(visit);
    visiting.delete(node);
    sorted.add(node);
  }
  visit(target);
  return sorted;
}

/** One cache per execution, parallel dependencies, structured interruption. */
export function resolve<T, R>(target: Resource<T, R>): Step<T, R> {
  return Effect.gen(function*() {
    const nodes = yield* attempt(() => order(target));
    const steps = new Map<Resource<unknown, R>, Step<unknown, R>>();
    for (const node of nodes) {
      const inputs = node.dependencies.map(dep => steps.get(dep)!);
      const step = Effect.flatMap(
        Effect.all(inputs, {concurrency: 'unbounded'}),
        values => node.evaluate(...values),
      );
      steps.set(node, yield* Effect.cached(step));
    }
    return yield* (steps.get(target)! as Step<T, R>);
  });
}

/** For callers needing a value only. Use resolve inside a scope for leases. */
export function prepare<T>(target: Resource<T>, signal?: AbortSignal) {
  return run(Effect.scoped(resolve(target)), signal);
}

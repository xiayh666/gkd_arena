import * as Effect from 'effect/Effect';
import * as Deferred from 'effect/Deferred';
import type * as Scope from 'effect/Scope';
import {asError, attempt, fromPromise, run} from './tasks';

type Step<T> = Effect.Effect<T, Error, Scope.Scope>;

/** A plan is inert. Resources may hold leases until the caller closes its scope. */
export interface Resource<T> {
  readonly dependencies: readonly Resource<unknown>[];
  readonly evaluate: (...inputs: unknown[]) => Step<T>;
}

export function task<T>(effect: Step<T>): Resource<T> {
  return {dependencies: [], evaluate: () => effect};
}

type Inputs<Steps extends readonly Resource<unknown>[]> = {
  -readonly [K in keyof Steps]: Steps[K] extends Resource<infer Value> ? Value : never;
};

export function afterTask<const Steps extends readonly Resource<unknown>[], Output>(
  dependencies: Steps,
  build: (...inputs: Inputs<Steps>) => Step<Output>,
): Resource<Output> {
  return {dependencies, evaluate: (...inputs) => build(...inputs as Inputs<Steps>)};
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

export function after<const Steps extends readonly Resource<unknown>[], Output>(
  dependencies: Steps,
  load: (signal: AbortSignal, ...inputs: Inputs<Steps>) => Output | Promise<Output>,
): Resource<Output> {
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
function order(target: Resource<unknown>) {
  const visiting = new Set<Resource<unknown>>();
  const sorted = new Set<Resource<unknown>>();
  function visit(node: Resource<unknown>) {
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
export function resolve<T>(target: Resource<T>): Step<T> {
  return Effect.gen(function*() {
    const nodes = yield* attempt(() => order(target));
    const steps = new Map<Resource<unknown>, Step<unknown>>();
    for (const node of nodes) {
      const inputs = node.dependencies.map(dep => steps.get(dep)!);
      const step = Effect.flatMap(
        Effect.all(inputs, {concurrency: 'unbounded'}),
        values => node.evaluate(...values),
      );
      steps.set(node, yield* Effect.cached(step));
    }
    return yield* (steps.get(target)! as Step<T>);
  });
}

/** For callers needing a value only. Use resolve inside a scope for leases. */
export function prepare<T>(target: Resource<T>, signal?: AbortSignal) {
  return run(Effect.scoped(resolve(target)), signal);
}

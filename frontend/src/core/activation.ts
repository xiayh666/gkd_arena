import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {afterTask, resolve, task, type Resource} from './preparation';
import {observe} from './tasks';
import type {Application} from './application';

export interface Preparation {
  onReady: () => void;
  onDefer: () => void;
  onLoadError: (message: string) => void;
}

export type Plan<T, R = never> = (ready: Resource<void>) => {
  content: Resource<T, R>;
  ready: Resource<unknown, R>;
};

/** Stage content first, then publish once every condition passes. The scope
 * stays alive through use, including the transition from staging to active. */
type Events<T> = {
  waiting: (callbacks: Preparation) => void;
  stage: (content: T, callbacks: Preparation) => void;
  publish: (content: T) => void;
  cancel: (message?: string) => void;
};

export function activate<T>(plan: Plan<T>, events: Events<T>) {
  return activateIn(observe, plan, events);
}

export function activateIn<T, R>(watch: Application<R>['observe'], plan: Plan<T, R>, events: Events<T>): () => void {
  const gate = Deferred.makeUnsafe<void>();
  let phase: 'preparing' | 'active' | 'closed' = 'preparing';
  let interrupt = () => {};
  const cancel = (message?: string) => {
    if (phase !== 'preparing') return;
    phase = 'closed';
    interrupt();
    events.cancel(message);
  };
  const callbacks: Preparation = {
    onReady: () => { if (phase === 'preparing') Deferred.doneUnsafe(gate, Effect.void); },
    onDefer: () => cancel(),
    onLoadError: cancel,
  };
  const program = Effect.scoped(Effect.gen(function*() {
    events.waiting(callbacks);
    if (phase !== 'preparing') return;
    const target = plan(task(Deferred.await(gate)));
    const staged = afterTask([target.content], value => Effect.sync(() => {
      if (phase === 'preparing') events.stage(value, callbacks);
      return value;
    }));
    const content = yield* resolve(afterTask([staged, target.ready], (value, _ready) => Effect.succeed(value)));
    if (phase !== 'preparing') return;
    phase = 'active';
    events.publish(content);
    yield* Effect.never;
  }));
  interrupt = watch(program, {
    success: () => {},
    failure: error => cancel(error.message),
  });
  // A synchronous listener may have deferred before runCallback returned.
  if (isClosed()) interrupt();
  function isClosed() { return phase === 'closed'; }
  return () => {
    phase = 'closed';
    interrupt();
  };
}

import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import {afterTask, resolve, task, type Resource} from './preparation';
import {observe} from './tasks';

export interface Preparation {
  onReady: () => void;
  onDefer: () => void;
  onLoadError: (message: string) => void;
}

export type Plan<T> = (ready: Resource<void>) => {
  content: Resource<T>;
  ready: Resource<unknown>;
};

/** Stage content first, then publish once every condition passes. The scope
 * stays alive through use, including the transition from staging to active. */
export function activate<T>(plan: Plan<T>, events: {
  waiting: (callbacks: Preparation) => void;
  stage: (content: T, callbacks: Preparation) => void;
  publish: (content: T) => void;
  cancel: (message?: string) => void;
}): () => void {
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
  interrupt = observe(program, {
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

import * as Cause from 'effect/Cause';
import type * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import {launch, type Application, type Lifetime} from '@/core/application';

export async function startApplication<R>(layer: Layer.Layer<R>) {
  const defects: Error[] = [];
  let close!: () => Promise<void>;
  const app = await new Promise<Application<R>>((ready, reject) => {
    close = launch(layer, ready, error => { defects.push(error); reject(error); });
  });
  return {app, close, defects};
}

export async function mount<R, A>(parent: Application<R>, layer: Layer.Layer<A, never, NoInfer<R>>, lifetime?: Lifetime) {
  let release!: () => void;
  const app = await new Promise<Application<R | A>>(ready => {
    release = parent.mount(layer, ready, lifetime);
  });
  return {app, release};
}

export async function value<R, A, E>(app: Application<R>, task: Effect.Effect<A, E, R>) {
  const exit = await app.execute(task);
  if (exit._tag === 'Failure') throw Cause.squash(exit.cause);
  return exit.value;
}

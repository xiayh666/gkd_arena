import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Random from 'effect/Random';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {Notices} from '../core/notices';
import type {ResourceLink} from '../downloads/connection';
import type {DownloadService} from '../downloads/library';
import {initialExperiment, simulateExperiment} from './experiment';
import type {ExperimentLoaded} from './obstacle-simulation';

interface ExperimentState {
  loaded?:ExperimentLoaded;
  selected:number;
  error?:string;
  running:boolean;
  requestMs:number | null;
}
export const initialSample: ExperimentState = {selected:-1, running:false, requestMs:null};

const makeExperiment = Effect.gen(function*() {
  const state = yield* SubscriptionRef.make(initialSample);
  const resources = yield* Effect.context<DownloadService | ResourceLink>();
  const notices = yield* Notices;
  // Make the published state the reservation. A subscriber can retry as
  // soon as it sees a failure, even within the publishing call stack.
  const open = initialExperiment.pipe(
    Effect.provideContext(resources),
    Effect.matchEffect({
      onSuccess: sample => SubscriptionRef.set(state, {...initialSample, ...sample}),
      onFailure: error => SubscriptionRef.set(state, {...initialSample, error:error.message}),
    }),
  );
  const retry = Effect.gen(function*() {
    const accepted = yield* SubscriptionRef.modify(state, (before): [boolean, ExperimentState] =>
      before.error === undefined ? [false, before] : [true, initialSample]);
    if (accepted) yield* open;
  });
  const select = (index:number) => SubscriptionRef.update(state, before => ({...before, selected:index}));

  // Keep displaying the last coherent sample until a complete replacement
  // arrives. Only an explicit reroll chooses a new seed.
  const reserve = SubscriptionRef.modify(state, (before): [ExperimentLoaded | undefined, ExperimentState] =>
    !before.loaded || before.running ? [undefined, before] : [before.loaded, {...before, running:true}]);
  const simulate = (density:number, reroll = false) => Effect.acquireUseRelease(
    reserve,
    loaded => Effect.gen(function*() {
      if (!loaded) return;
      const seed = reroll ? yield* Random.nextIntBetween(0, 0xffffffff) : loaded.meta.generation?.seed ?? 9811;
      const started = yield* Clock.currentTimeMillis;
      yield* simulateExperiment(density, seed).pipe(
        Effect.provideContext(resources),
        Effect.matchEffect({
          onFailure: error => notices.post(error.name === 'TimeoutError' ? '推演已超时，请重试' : error.message, 'error'),
          onSuccess: next => Effect.gen(function*() {
            const requestMs = (yield* Clock.currentTimeMillis) - started;
            yield* SubscriptionRef.update(state, before => ({
              ...before, requestMs, loaded:next, selected:before.selected < next.meta.width * next.meta.height ? before.selected : -1,
            }));
          }),
        }),
      );
    }),
    loaded => loaded ? SubscriptionRef.update(state, before => ({...before, running:false})) : Effect.void,
  );
  yield* Effect.forkScoped(open, {startImmediately:true});
  return {snapshot:SubscriptionRef.get(state), changes:SubscriptionRef.changes(state), retry, select, simulate};
});

export class ObstacleExperiment extends Context.Service<ObstacleExperiment, Effect.Success<typeof makeExperiment>>()('arena/ObstacleExperiment') {}
export const experimentLayer = Layer.effect(ObstacleExperiment, makeExperiment);

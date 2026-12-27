import * as Context from 'effect/Context';
import * as Data from 'effect/Data';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {WorkspaceTransport} from '../core/http';
import {Notices} from '../core/notices';
import {StorageAccess} from '../core/storage';
import type {SimResponse} from '../simulation/runtime';
import {missionClient, missionIdentity} from './mission';
import {mppiDefaults, type MppiKey} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';
import {validPoints, type Point} from './routes';
import {initialTuning, openTuning, type TuningState} from './tuning-session';

interface PlannerHost {
  robot: string;
  simulation?: SimResponse;
  storageKey: string;
}
interface PlannerState {
  tuning: TuningState;
  busy: boolean;
  accepted: boolean;
}
export const initialPlanner: PlannerState = {tuning:initialTuning, busy:false, accepted:false};

export class MissionUnavailable extends Data.TaggedError('MissionUnavailable')<{
  readonly reason: 'parameters' | 'session' | 'route';
  readonly message: string;
}> {}

export function canStartMission(value: NavigationResult | null, route: Point[], paused: boolean) {
  const scan = value?.available ? value.snapshot : undefined;
  return !!value?.runtime_generation && !!scan?.generation && !paused && !scan.planner_error &&
    scan.planner_ready !== false && scan.localization_ready !== false && scan.state === 'tracking' &&
    !!scan.support_grid && validPoints(route);
}

const makePlanner = (host: PlannerHost) => Effect.gen(function*() {
  const transport = yield* WorkspaceTransport;
  const notices = yield* Notices;
  const storage = yield* StorageAccess;
  const submit = missionClient(host.simulation ?? transport.send, host.robot);
  const state = yield* SubscriptionRef.make(initialPlanner);
  const patch = (change: Partial<PlannerState>) => SubscriptionRef.update(state, before => ({...before, ...change}));
  const publish = yield* FiberSet.makeRuntime<never>();
  const settingsKey = (scale:number) => scale === 1 ? host.storageKey : host.storageKey + ':scale:' + scale;
  const tuning = yield* openTuning({
    submit,
    read: scale => storage.device().getItem(settingsKey(scale)) ?? (scale !== 1 ? storage.device().getItem(host.storageKey) : null),
    save: (raw, scale) => storage.device().setItem(settingsKey(scale), raw),
    error: message => { publish(notices.post(message, 'error')); },
    publish: value => { publish(patch({tuning:value})); },
  });
  let value: NavigationResult | null = null, paused = false;
  let owner = yield* Deferred.make<void>();

  // A new pose frame alone never interrupts a command. Losing the localization
  // identity revokes both its task and its outstanding configuration writes.
  const observe = (next: NavigationResult | null, stopped: boolean) => Effect.gen(function*() {
    const changed = missionIdentity(value) !== missionIdentity(next);
    value = next;
    paused = stopped;
    if (changed) {
      const previous = owner;
      owner = Deferred.makeUnsafe<void>();
      tuning.endCommand();
      yield* Deferred.succeed(previous, undefined);
      yield* patch({accepted:false, busy:false});
    }
    tuning.observe(next);
  });

  const command = Effect.fn('Navigation.command')(function*(enabled: boolean, route: Point[], controller: string) {
    if (SubscriptionRef.getUnsafe(state).busy) return false;
    const scan = value?.available ? value.snapshot : undefined;
    if (!value?.runtime_generation || !scan?.generation)
      return yield* Effect.fail(new MissionUnavailable({reason:'session', message:'定位会话不可用，请等待最新反馈。'}));
    if (enabled && !canStartMission(value, route, paused))
      return yield* Effect.fail(new MissionUnavailable({reason:'route', message:'请检查路线、地面支撑和定位状态。'}));
    const {config, errors} = tuning.current();
    const invalid = Object.keys(errors).length > 0;
    if (enabled && invalid)
      return yield* Effect.fail(new MissionUnavailable({reason:'parameters', message:errors.radius ?? '请修正参数后再开始导航'}));

    const token = owner;
    const request = submit(value, {
      // An incomplete draft must never prevent an explicit stop.
      enabled, route:enabled || validPoints(route) ? route : [], config:invalid ? mppiDefaults : config,
      ...(host.simulation ? {controller} : {}),
    });
    const reserved = yield* SubscriptionRef.modify(state, (before): [boolean, PlannerState] =>
      before.busy || owner !== token ? [false, before] : [true, {...before, busy:true}]);
    if (!reserved) return false;
    tuning.beginCommand();
    let confirmed = false;
    return yield* Effect.gen(function*() {
      const result = yield* Effect.raceFirst(request, Deferred.await(token));
      if (!result || owner !== token) return false;
      tuning.endCommand(result, enabled);
      confirmed = true;
      yield* patch({accepted:enabled});
      return true;
    }).pipe(Effect.ensuring(Effect.suspend(() => {
      if (owner !== token) return Effect.void;
      if (!confirmed) tuning.endCommand();
      return patch({busy:false});
    })));
  });

  return {
    changes: SubscriptionRef.changes(state), snapshot: SubscriptionRef.get(state), observe, command,
    change: (key: MppiKey, text: string) => Effect.sync(() => tuning.change(key, text)),
    reset: Effect.sync(tuning.reset), readRunning: Effect.sync(tuning.readRunning), commit: Effect.sync(tuning.commit),
  };
});

export class Planner extends Context.Service<Planner, Effect.Success<ReturnType<typeof makePlanner>>>()('arena/Planner') {}
export const plannerLayer = (host: PlannerHost) => Layer.effect(Planner, makePlanner(host));

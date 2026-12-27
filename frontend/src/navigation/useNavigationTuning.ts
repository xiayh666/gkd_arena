import * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo} from 'react';
import {useStorageKey} from '../accounts/account';
import {useService} from '../ui/useService';
import type {SimResponse} from '../simulation/runtime';
import {useNotifications} from '../ui/notifications';
import {footprint, parseTuning, type MppiKey} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';
import {initialPlanner, MissionUnavailable, Planner, plannerLayer} from './planner';
import type {Point} from './routes';

const changes = Effect.map(Planner, planner => planner.changes);

export function useNavigationTuning(robot: string, value: NavigationResult | null, storageKey: string,
                                    simulation?: SimResponse, paused = false) {
  const notify = useNotifications();
  const key = useStorageKey('arena.navigation.tuning.' + storageKey + ':' + robot);
  const layer = useMemo(() => plannerLayer({robot, simulation, storageKey:key}), [key, robot, simulation]);
  const {state, dispatch, ready} = useService(layer, changes, initialPlanner);
  useLayoutEffect(() => {
    if (ready) dispatch(Effect.flatMap(Planner, app => app.observe(value, paused)));
  }, [ready, dispatch, value, paused]);

  function command(enabled: boolean, route: Point[], controller: string, accepted: () => void, invalid: () => void) {
    dispatch(Effect.flatMap(Planner, app => app.command(enabled, route, controller)).pipe(
      Effect.match({
        onSuccess(applied) {
          if (!applied) return;
          accepted();
          notify(enabled ? '导航已启动并申请接管' : '导航已取消并释放接管', 'success');
        },
        onFailure(error) {
          if (error instanceof MissionUnavailable && error.reason === 'parameters') invalid();
          notify(error.message || '任务请求失败', error instanceof MissionUnavailable ? 'warning' : 'error');
        },
      }),
    ));
  }

  return {
    ...state.tuning, ...parseTuning(state.tuning.draft, state.tuning.scale), footprint:footprint(state.tuning.scale),
    command, submitting: !ready || state.busy, accepted: state.accepted,
    change: (key: MppiKey, text: string) => dispatch(Effect.flatMap(Planner, app => app.change(key, text))),
    commit: () => dispatch(Effect.flatMap(Planner, app => app.commit)),
    reset: () => dispatch(Effect.flatMap(Planner, app => app.reset)),
    readRunning: () => dispatch(Effect.flatMap(Planner, app => app.readRunning)),
  };
}

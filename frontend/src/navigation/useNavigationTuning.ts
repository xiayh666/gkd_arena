import * as Effect from 'effect/Effect';
import {useLayoutEffect, useRef, useState} from 'react';
import {lifetime} from '../core/lifetime';
import {workspaceResponse} from '../downloads/workspace';
import type {SimResponse} from '../simulation/runtime';
import {useNotifications} from '../ui/notifications';
import {missionClient, type MissionReceipt} from './mission';
import {parseTuning, type MppiKey} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';
import {initialTuning, openTuning, type TuningSession} from './tuning-session';

export function useNavigationTuning(robot: string, value: NavigationResult | null, storageKey: string,
                                    transport: SimResponse = workspaceResponse) {
  const notify = useNotifications();
  const key = 'arena.navigation.tuning.' + storageKey + ':' + robot;
  const current = useRef<TuningSession>();
  const [state, publish] = useState(initialTuning);
  useLayoutEffect(() => lifetime(Effect.gen(function*() {
    current.current = yield* openTuning({
      submit: missionClient(transport, robot), publish,
      read: () => localStorage.getItem(key),
      save: raw => localStorage.setItem(key, raw),
      error: message => notify(message, 'error'),
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => { current.current = undefined; }));
  })), [key, robot, transport, notify]);
  useLayoutEffect(() => {
    current.current?.observe(value);
  }, [key, robot, transport, notify, value]);
  return {
    ...state, ...parseTuning(state.draft),
    change: (key: MppiKey, text: string) => current.current?.change(key, text),
    commit: () => current.current?.commit(),
    reset: () => current.current?.reset(),
    markStarted: (reply: MissionReceipt) => current.current?.markStarted(reply),
    readRunning: () => current.current?.readRunning(),
  };
}

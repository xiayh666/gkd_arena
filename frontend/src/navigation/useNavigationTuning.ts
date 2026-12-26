import {useLayoutEffect, useState} from 'react';
import {useStorageKey} from '../accounts/account';
import {useScoped} from '../ui/useScoped';
import {workspaceResponse} from '../downloads/workspace';
import type {SimResponse} from '../simulation/runtime';
import {useNotifications} from '../ui/notifications';
import {missionClient, type MissionReceipt} from './mission';
import {parseTuning, type MppiKey} from './navigation-tuning';
import type {NavigationResult} from './navigation-view';
import {initialTuning, openTuning} from './tuning-session';

export function useNavigationTuning(robot: string, value: NavigationResult | null, storageKey: string,
                                    transport: SimResponse = workspaceResponse) {
  const notify = useNotifications();
  const key = useStorageKey('arena.navigation.tuning.' + storageKey + ':' + robot);
  const [state, publish] = useState(initialTuning);
  const current = useScoped(() => openTuning({
    submit: missionClient(transport, robot), publish,
    read: () => localStorage.getItem(key),
    save: raw => localStorage.setItem(key, raw),
    error: message => notify(message, 'error'),
  }), [key, robot, transport, notify]);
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

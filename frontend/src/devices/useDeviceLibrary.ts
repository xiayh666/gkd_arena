import * as Effect from 'effect/Effect';
import {useCallback, useLayoutEffect, useMemo, useRef} from 'react';
import type {DeviceModel} from '../api';
import {useService} from '../ui/useService';
import type {DeviceModelEntry, ModelDetails} from './device-models';
import {DeviceLibrarySession, deviceLibraryLayer, initialLibrary} from './session';

const changes = Effect.map(DeviceLibrarySession, session => session.changes);

export function useDeviceLibrary(selected: string | null) {
  const {state, dispatch} = useService(deviceLibraryLayer, changes, initialLibrary);
  const owner = useMemo(() => Symbol(), [selected]);
  const current = useRef(owner);
  useLayoutEffect(() => { current.current = owner; });

  // Catalog receipts still belong to this library after navigation. Dialog
  // actions, route changes and editor retries only belong to the initiating view.
  function submit<A>(command: (session: DeviceLibrarySession['Service']) => Effect.Effect<A | undefined>,
                     success: (value: A) => void) {
    if (current.current !== owner) return;
    dispatch(Effect.map(Effect.flatMap(DeviceLibrarySession, command), value => {
      if (value !== undefined && current.current === owner) success(value);
    }));
  }

  const refresh = useCallback((editing: boolean) => {
    dispatch(Effect.flatMap(DeviceLibrarySession, session => session.refresh(editing)));
  }, [dispatch]);

  return {
    ...state, refresh,
    saved:(entry: DeviceModelEntry) => dispatch(Effect.flatMap(DeviceLibrarySession, session => session.saved(entry))),
    restore:() => dispatch(Effect.flatMap(DeviceLibrarySession, session => session.restore)),
    create:(model: DeviceModel, opened: (entry: DeviceModelEntry) => void) =>
      submit(session => session.create(model), opened),
    inspect:(entry: DeviceModelEntry, show: (details: ModelDetails) => void) =>
      submit(session => session.inspect(entry), show),
    remove:(entry: DeviceModelEntry, removed: (name: string) => void) =>
      submit(session => session.remove(entry), removed),
    reload:(loaded: (entries: DeviceModelEntry[]) => void) => submit(session => session.reload, loaded),
  };
}

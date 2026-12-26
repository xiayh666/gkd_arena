import { createContext, useContext, useLayoutEffect, useMemo, useState } from "react";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { Preferences, type FilterSpec } from "./application/preferences";
import type { Query, Result } from "./application/query";
import type { Services, Store } from "./application/store";

const Context = createContext<Store | null>(null);
export const StoreProvider = Context.Provider;
export function useStore() {
  const store = useContext(Context);
  if (!store) throw Error("资源服务尚未装配");
  return store;
}

// Scope subscriptions to committed selections. Changing A → B → A creates a
// fresh owner, so a late callback cannot publish an old result into the UI.
export function useSnapshot<A>(source: Stream.Stream<A, never, Services> | undefined, initial: A) {
  const store = useStore();
  const owner = useMemo(() => Symbol(), [store, source]);
  const [snapshot, set] = useState<{owner: symbol; value: A}>();
  useLayoutEffect(() => {
    if (!source) return;
    return store.observe(Stream.runForEach(source, value => Effect.sync(() => set({owner, value}))));
  }, [store, source, owner]);
  return snapshot?.owner === owner ? snapshot.value : initial;
}

export function useQuery<A>(open?: Effect.Effect<Query<A>, never, Services | Scope.Scope>) {
  const store = useStore();
  const source = useMemo(() => open && Stream.unwrap(Effect.map(open, session =>
    Stream.map(session.changes, state => ({...state, retry: () => store.dispatch(session.refresh)}))
  )), [store, open]);
  return useSnapshot<Result<A> & {retry(): void}>(source, {pending: !!open, retry() {}});
}

const preferences = Stream.unwrap(Effect.map(Preferences, prefs => prefs.changes));
export function usePreferences() {
  const {dispatch} = useStore();
  const state = useSnapshot(preferences, {favorites: [], presets: []});
  return {
    ...state,
    toggle: (series: string) => dispatch(Effect.flatMap(Preferences, prefs => prefs.toggle(series))),
    save: (name: string, filters: FilterSpec) => dispatch(Effect.flatMap(Preferences, prefs => prefs.save(name, filters))),
    remove: (name: string) => dispatch(Effect.flatMap(Preferences, prefs => prefs.remove(name)))
  };
}

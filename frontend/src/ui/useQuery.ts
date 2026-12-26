import type * as Effect from 'effect/Effect';
import {useCallback, useLayoutEffect, useReducer, useState} from 'react';
import {observe} from '../core/tasks';

type Query<A> =
  | {status: 'pending'; data?: A; error?: undefined}
  | {status: 'success'; data: A; error?: undefined}
  | {status: 'failure'; data?: A; error: Error};

// The key identifies the full query. Only a refresh of the same key keeps
// its last value. Never paint the previous account, device or search result
// while a different query starts. Cleanup interrupts delays and reads alike.
export function useQuery<A, E>(key: string, load: () => Effect.Effect<A, E>, enabled = true) {
  const [revision, reload] = useReducer(value => value + 1, 0);
  const [result, set] = useState<{key: string; query: Query<A>}>();
  const query: Query<A> = result?.key === key ? result.query : {status: 'pending'};
  useLayoutEffect(() => {
    if (!enabled) return;
    set(before => ({key, query: {status: 'pending', data: before?.key === key ? before.query.data : undefined}}));
    return observe(load(), {
      success: data => set({key, query: {status: 'success', data}}),
      failure: error => set(before => ({key, query: {status: 'failure', error,
        data: before?.key === key ? before.query.data : undefined}})),
    });
  }, [key, revision, enabled]);
  // A confirmed local mutation can replace part of a loaded collection.
  // Keep the key guard even if its caller outlives the original selection.
  const update = useCallback((change: (previous: A) => A) => {
    set(before => before?.key === key && before.query.status === 'success' ?
      {key, query:{status:'success', data:change(before.query.data)}} : before);
  }, [key]);
  return {...query, loading: enabled && query.status === 'pending', update, reload: useCallback(() => reload(), [])};
}

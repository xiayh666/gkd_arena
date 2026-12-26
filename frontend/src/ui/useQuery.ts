import type * as Effect from 'effect/Effect';
import {useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState} from 'react';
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
  const owner = useMemo(() => Symbol(key), [key]);
  const reader = useRef<{owner: symbol; stop: () => void}>();
  const [result, set] = useState<{owner: symbol; query: Query<A>}>();
  const query: Query<A> = result?.owner === owner ? result.query : {status: 'pending'};
  useLayoutEffect(() => {
    if (!enabled) return;
    set(before => ({owner, query: {status: 'pending', data: before?.owner === owner ? before.query.data : undefined}}));
    let live = true;
    const interrupt = observe(load(), {
      success: data => { if (live) set({owner, query: {status: 'success', data}}); },
      failure: error => {
        if (live) set(before => ({owner, query: {status: 'failure', error,
          data: before?.owner === owner ? before.query.data : undefined}}));
      },
    });
    const stop = () => {
      live = false;
      interrupt();
    };
    reader.current = {owner, stop};
    return () => { reader.current = undefined; stop(); };
  }, [owner, revision, enabled]);

  // A read started before a confirmed local mutation can return a stale
  // collection. Retire it, even if the transport cannot interrupt the read.
  const update = useCallback((change: (previous: A) => A) => {
    if (reader.current?.owner !== owner || query.data === undefined) return;
    reader.current.stop();
    set(before => before?.owner === owner && before.query.data !== undefined ?
      {owner, query:{status:'success', data:change(before.query.data)}} : before);
  }, [owner, query.data]);
  const refresh = useCallback(() => { if (reader.current?.owner === owner) reload(); }, [owner]);
  return {...query, loading: enabled && query.status === 'pending', update, reload: refresh};
}

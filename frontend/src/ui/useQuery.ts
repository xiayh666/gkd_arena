import * as Effect from 'effect/Effect';
import * as Stream from 'effect/Stream';
import {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {Services} from '../application/workspace';
import {openQuery, type Query} from '../core/query';
import {useServices} from './Application';
import {useScoped} from './useScoped';

// A different key never paints the previous account, device or search result.
export function useQuery<A, E>(key: string, load: () => Effect.Effect<A, E, Services>, enabled = true) {
  const app = useServices();
  const owner = useMemo(() => Symbol(key), [app, key]);
  const [result, set] = useState<{owner: symbol; query: Query<A>}>();
  const latest = useRef({load, enabled});
  useLayoutEffect(() => { latest.current = {load, enabled}; });
  const session = useScoped(() => Effect.gen(function*() {
    const query = yield* openQuery<A>();
    yield* Effect.forkScoped(Stream.runForEach(query.changes, value =>
      Effect.sync(() => set({owner, query:value}))), {startImmediately:true});
    return query;
  }), [owner]);
  const reload = useCallback(() => {
    if (latest.current.enabled && session.current) app.dispatch(session.current.reload(latest.current.load));
  }, [app, session]);
  useLayoutEffect(() => {
    if (enabled) reload();
    else if (session.current) app.dispatch(session.current.pause);
  }, [app, enabled, reload, session]);
  const update = useCallback((change: (previous: A) => A) => {
    if (session.current) app.dispatch(session.current.update(change));
  }, [app, session]);
  const query: Query<A> = result?.owner === owner ? result.query : {status:'pending'};
  return {...query, loading: enabled && query.status === 'pending', update, reload};
}

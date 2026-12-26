import type * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo, useState} from 'react';
import type {CatalogUpdates} from '../application/catalog';
import type {WorkspaceTransport} from '../core/http';
import type {DraftRules} from '../core/revisions';
import {useCommand} from '../ui/useCommand';
import {useRevision} from '../ui/useRevision';
import type {RobotEdits} from './editing';

type Query<T> = {
  loading: boolean;
  error?: Error;
  reload(): void;
  update(change: (previous: T) => T): void;
};

type Options<T, D extends {revision: string}, A> = {
  key: string;
  query: Query<T>;
  source: D | undefined;
  rules: DraftRules<D, A, RobotEdits | WorkspaceTransport | CatalogUpdates>;
  read: Effect.Effect<T, Error, WorkspaceTransport>;
  select(value: T): D | undefined;
  replace(value: T, saved: D): T;
  failed(error: Error): void;
  mutating?: boolean;
};

// Server refreshes observe revisions. Only the explicit discard action may
// replace a dirty draft, and only after the selected document is read again.
export function useDocument<T, D extends {revision: string}, A>(options: Options<T, D, A>) {
  const {key, source, rules, query, mutating} = options;
  const discard = useCommand(key);
  const owner = useMemo(() => Symbol(key), [key]);
  const [queued, request] = useState<symbol>();
  const reading = query.loading || discard.busy;
  const edit = useRevision<D, A>(key, source, {
    ...rules,
    paused:rules.paused || reading || mutating,
    committed(saved) {
      query.update(before => options.replace(before, saved));
      rules.committed?.(saved);
    },
  });
  const busy = reading || edit.saving || !!mutating;
  const refreshing = busy || edit.dirty || !!rules.paused;
  useLayoutEffect(() => {
    if (queued === owner && !refreshing) {
      request(undefined);
      query.reload();
    }
  }, [queued, owner, refreshing, query.reload]);

  function discardChanges() {
    if (busy) return;
    request(undefined);
    if (!source) return query.reload();
    void discard.submit(options.read, {
      success(next) {
        const latest = options.select(next);
        if (!latest) return options.failed(Error('此配置已不存在，本地草稿已保留。'));
        query.update(() => next);
        edit.discard(latest);
      },
      failure:options.failed,
    });
  }
  function retry() {
    if (busy) return;
    if (query.error) return query.reload();
    if (edit.blocked && edit.blocked !== 'conflict') edit.retry();
  }
  return {
    ...edit, reading, busy, retry, discardChanges,
    canRetry:!!query.error || (!!edit.blocked && edit.blocked !== 'conflict'),
    reload:() => request(owner),
  };
}

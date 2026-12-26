import {useLayoutEffect, useMemo, useState} from 'react';
import {StorageAccess} from '../core/storage';
import type {Services} from '../application/workspace';
import {useServices} from './Application';
import {openRevisionIn, type DraftRules, type DraftSnapshot} from '../core/revisions';
import {useScoped} from './useScoped';

// Changing a key releases the old writer. A new revision of the same key
// is an observation and must not silently replace unconfirmed edits.
export function useRevision<D extends {revision: string}, A>(
  key: string, source: D | undefined, rules: DraftRules<D, A, Services>,
) {
  const app = useServices();
  const storage = app.read(StorageAccess);
  const owner = useMemo(() => Symbol(key), [app, key, !!source]);
  const [snapshot, set] = useState<{owner: symbol; view: DraftSnapshot<D, A>}>();
  const current = useScoped(() => source && openRevisionIn(app.observe, source, rules, {
    get: () => storage.device().getItem(key),
    put: raw => storage.device().setItem(key, raw),
    remove: () => storage.device().removeItem(key),
  }, view => set({owner, view})), [owner]);
  useLayoutEffect(() => { current.current?.configure(rules); });
  useLayoutEffect(() => { if (source) current.current?.observe(source); }, [owner, source]);
  const view = source && snapshot?.owner === owner ? snapshot.view : undefined;
  return {
    draft: view?.draft, saved: view?.saved, dirty: view?.dirty ?? false, saving: view?.saving ?? false,
    blocked: view?.blocked, failure: view?.failure,
    change: (draft: A) => current.current?.change(draft),
    modify: (f: (previous: A) => A) => current.current?.modify(f),
    discard: (doc: D) => current.current?.discard(doc),
    retry: (doc?: D) => current.current?.retry(doc),
  };
}

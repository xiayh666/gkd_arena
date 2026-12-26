import {useLayoutEffect, useState} from 'react';
import {openRevision, type DraftRules, type DraftSnapshot} from '../core/revisions';
import {useScoped} from './useScoped';

// Changing a key releases the old writer. A new revision of the same key
// is an observation and must not silently replace unconfirmed edits.
export function useRevision<D extends {revision: string}, A>(
  key: string, source: D | undefined, rules: DraftRules<D, A>,
) {
  const [snapshot, set] = useState<{key: string; view: DraftSnapshot<D, A>}>();
  const current = useScoped(() => source && openRevision(source, rules, {
    get: () => localStorage.getItem(key),
    put: raw => localStorage.setItem(key, raw),
    remove: () => localStorage.removeItem(key),
  }, view => set({key, view})), [key, !!source]);
  useLayoutEffect(() => { current.current?.configure(rules); });
  useLayoutEffect(() => { if (source) current.current?.observe(source); }, [key, source]);
  const view = source && snapshot?.key === key ? snapshot.view : undefined;
  return {
    draft: view?.draft, saved: view?.saved, dirty: view?.dirty ?? false, saving: view?.saving ?? false,
    blocked: view?.blocked, failure: view?.failure,
    change: (draft: A) => current.current?.change(draft),
    modify: (f: (previous: A) => A) => current.current?.modify(f),
    discard: (doc: D) => current.current?.discard(doc),
    retry: (doc?: D) => current.current?.retry(doc),
  };
}

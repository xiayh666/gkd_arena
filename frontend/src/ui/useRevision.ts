import * as Effect from 'effect/Effect';
import {useLayoutEffect, useMemo, useState} from 'react';
import {openRevision, type DraftRules, type DraftSnapshot} from '../core/revisions';
import {useScoped} from './useScoped';

// Changing a key releases the old writer. A new revision of the same key
// is an observation and must not silently replace unconfirmed edits.
export function useRevision<D extends {revision: string}, A>(
  key: string, source: D | undefined, rules: DraftRules<D, A>,
) {
  const owner = useMemo(() => Symbol(key), [key, !!source]);
  const [snapshot, set] = useState<{owner: symbol; view: DraftSnapshot<D, A>}>();
  const current = useScoped(() => source && Effect.map(openRevision(source, rules, {
    get: () => localStorage.getItem(key),
    put: raw => localStorage.setItem(key, raw),
    remove: () => localStorage.removeItem(key),
  }, view => set({owner, view})), editor => ({owner, editor})), [owner]);
  // Old dialog actions may outlive their editor, even across A → B → A.
  const active = () => current.current?.owner === owner ? current.current.editor : undefined;
  useLayoutEffect(() => { active()?.configure(rules); });
  useLayoutEffect(() => { if (source) active()?.observe(source); }, [owner, source]);
  const view = source && snapshot?.owner === owner ? snapshot.view : undefined;
  return {
    draft: view?.draft, saved: view?.saved, dirty: view?.dirty ?? false, saving: view?.saving ?? false,
    blocked: view?.blocked, failure: view?.failure,
    change: (draft: A) => active()?.change(draft),
    modify: (f: (previous: A) => A) => active()?.modify(f),
    discard: (doc: D) => active()?.discard(doc),
    retry: (doc?: D) => active()?.retry(doc),
  };
}

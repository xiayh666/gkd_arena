import {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useServices} from './Application';
import type {Services} from '../application/workspace';
import {activateIn, type Plan, type Preparation} from '../core/activation';

export type {Preparation} from '../core/activation';
export type ViewPlan<T> = (id: string, firstFrame: Parameters<Plan<T, Services>>[0]) => ReturnType<Plan<T, Services>>;

interface Options<T> {
  selected: string | null;
  plan: ViewPlan<T>;
  onOpen: (id: string) => void;
  onBack: () => void;
  onError: (message: string) => void;
}

interface Attempt<T> {
  id: string;
  content?: T;
  preparation?: Preparation;
}

// A card waits before navigating. A direct link waits before revealing.
// Navigating to the prepared id preserves the same attempt and mounted child.
export function usePreparedView<T>(options: Options<T>) {
  const app = useServices();
  const {selected} = options;
  const [intent, setIntent] = useState<{id: string; from: string | null} | null>(null);
  const opening = intent && intent.from === selected ? intent.id : null;
  const id = opening ?? selected;
  const [attempt, setAttempt] = useState<Attempt<T>>();
  const owner = useMemo(() => Symbol(), [app, id, selected]);
  const active = useRef<symbol>();
  const current = useRef(options);
  const pending = useRef<() => void>();

  useLayoutEffect(() => {
    active.current = owner;
    return () => { active.current = undefined; };
  }, [owner]);
  useLayoutEffect(() => {
    current.current = options;
    if (intent && intent.from !== selected) setIntent(null);
  });
  useLayoutEffect(() => {
    if (id === null) {
      setAttempt(undefined);
      return;
    }
    const release = activateIn<T, Services>(app.observe, ready => current.current.plan(id, ready), {
      waiting: preparation => setAttempt({id, preparation}),
      stage: (content, preparation) => setAttempt({id, content, preparation}),
      publish(content) {
        setAttempt({id, content});
        if (current.current.selected !== id) current.current.onOpen(id);
      },
      cancel(message) {
        setIntent(null);
        if (message !== undefined) current.current.onError(message);
        if (current.current.selected === id) current.current.onBack();
      },
    });
    pending.current = release;
    return () => {
      release();
      pending.current = undefined;
    };
  }, [id, app]);

  const open = useCallback((next: string) => {
    if (active.current !== owner || next === id) return;
    pending.current?.();
    setIntent({id: next, from: selected});
  }, [owner, id, selected]);

  const match = attempt?.id === id ? attempt : undefined;
  return {
    id, open, opening, content:match?.content, preparation:match?.preparation,
    visible:!!match && !match.preparation && selected === id,
  };
}

export type PreparedViewState<T = unknown> = ReturnType<typeof usePreparedView<T>>;

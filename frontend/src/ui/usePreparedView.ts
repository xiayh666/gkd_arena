import {useCallback, useLayoutEffect, useRef, useState} from 'react';
import {after, prepare, resource, type Resource} from '../core/preparation';

export interface Preparation {
  onReady: () => void;
  onDefer: () => void;
  onLoadError: (message: string) => void;
}

export type ViewPlan<T> = (id: string, firstFrame: Resource<void>) => {
  content: Resource<T>;
  ready: Resource<unknown>;
};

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
  const {selected} = options;
  const [intent, setIntent] = useState<{id: string; from: string | null} | null>(null);
  const opening = intent && intent.from === selected ? intent.id : null;
  const id = opening ?? selected;
  const [attempt, setAttempt] = useState<Attempt<T>>();
  const current = useRef(options);
  const pending = useRef<AbortController>();

  useLayoutEffect(() => {
    current.current = options;
    if (intent && intent.from !== selected) setIntent(null);
  });
  useLayoutEffect(() => {
    if (id === null) {
      setAttempt(undefined);
      return;
    }
    const controller = new AbortController();
    const {signal} = controller;
    pending.current = controller;
    const cancel = (message?: string) => {
      if (pending.current !== controller || signal.aborted) return;
      controller.abort();
      setIntent(null);
      if (message !== undefined) current.current.onError(message);
      if (current.current.selected === id) current.current.onBack();
    };
    let rendered!: () => void;
    const frame = new Promise<void>(resolve => { rendered = resolve; });
    const preparation = {onReady:rendered, onDefer:() => cancel(), onLoadError:cancel};
    setAttempt({id, preparation});

    async function start(target: string) {
      try {
        const plan = current.current.plan(target, resource(() => frame));
        const mount = after([plan.content], (_, content) => {
          setAttempt({id:target, content, preparation});
          return content;
        });
        const content = await prepare(after([mount, plan.ready], (_, value, _ready) => value), signal);
        if (signal.aborted) return;
        pending.current = undefined;
        setAttempt({id:target, content});
        if (current.current.selected !== target) current.current.onOpen(target);
      } catch (error) {
        cancel(error instanceof Error ? error.message : String(error));
      }
    }
    void start(id);
    return () => {
      if (pending.current === controller) controller.abort();
      pending.current = undefined;
    };
  }, [id]);

  const open = useCallback((next: string) => {
    if (next === id) return;
    pending.current?.abort();
    setIntent({id: next, from: selected});
  }, [id, selected]);

  const match = attempt?.id === id ? attempt : undefined;
  return {
    id, open, opening, content:match?.content, preparation:match?.preparation,
    visible:!!match && !match.preparation && selected === id,
  };
}

export type PreparedViewState<T = unknown> = ReturnType<typeof usePreparedView<T>>;

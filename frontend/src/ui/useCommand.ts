import type * as Effect from 'effect/Effect';
import {useCallback, useState} from 'react';
import type {Completion} from '../core/TaskSlot';
import {useTaskSlot} from './useTaskSlot';

// One owner per form or editor. The slot reserves synchronously, even if
// React has yet to paint the disabled state after the first click.
export function useCommand() {
  const slot = useTaskSlot();
  const [busy, setBusy] = useState(false);
  const submit = useCallback(<A, E>(task: Effect.Effect<A, E>, events: Completion<A>) => {
    if (slot.busy) return Promise.resolve(undefined);
    setBusy(true);
    return slot.start(task, {
      ...events,
      settled() {
        setBusy(false);
        events.settled?.();
      },
    });
  }, [slot]);
  return {busy, submit};
}

import type * as Effect from 'effect/Effect';
import {useCallback, useState} from 'react';
import type {Application} from '../core/application';
import type {Completion} from '../core/TaskSlot';
import {useServices} from './Application';
import {useSlot} from './useTaskSlot';

export function useAppCommand<R>(app: Application<R>, identity?: string) {
  const slot = useSlot(app, identity);
  const [pending, set] = useState<typeof slot>();
  const cancel = useCallback(() => {
    slot.cancel();
    set(before => before === slot ? undefined : before);
  }, [slot]);
  const submit = useCallback(<A, E>(task: Effect.Effect<A, E, R>, events: Completion<A>) => {
    if (!slot.available) return Promise.resolve(undefined);
    set(slot);
    return slot.start(task, {
      ...events,
      settled() {
        set(before => before === slot ? undefined : before);
        events.settled?.();
      },
    });
  }, [slot]);
  return {busy: pending === slot && slot.busy, submit, cancel};
}

export function useCommand(identity?: string) {
  return useAppCommand(useServices(), identity);
}

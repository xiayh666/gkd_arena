import {useLayoutEffect, useMemo} from 'react';
import type {Application} from '../core/application';
import {CommandSlot} from '../core/TaskSlot';
import {useServices} from './Application';

export function useSlot<R>(app: Application<R>, identity?: string) {
  const slot = useMemo(() => new CommandSlot(app.execute), [app, identity]);
  useLayoutEffect(() => slot.attach(), [slot]);
  return slot;
}

export function useTaskSlot(identity?: string) {
  return useSlot(useServices(), identity);
}

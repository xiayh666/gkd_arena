import {useLayoutEffect, useState} from 'react';
import {TaskSlot} from '../core/TaskSlot';

export function useTaskSlot() {
  const [slot] = useState(() => new TaskSlot());
  useLayoutEffect(() => slot.cancel, [slot]);
  return slot;
}

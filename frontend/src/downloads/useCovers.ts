import {useSyncExternalStore} from 'react';
import {covers} from './covers';

export function useCovers() {
  return useSyncExternalStore(covers.subscribe, covers.snapshot);
}

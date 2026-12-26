import {useCallback, useSyncExternalStore} from 'react';
import {useServices} from '../ui/Application';
import {PreviewFrames} from './previews';

export function usePreviewFrame(key: string) {
  const frames = useServices().read(PreviewFrames);
  const subscribe = useCallback((changed: () => void) => frames.subscribe(key, changed), [frames, key]);
  return useSyncExternalStore(subscribe, () => frames.get(key));
}

import {useCallback, useEffect, useRef, useState} from 'react';
import type {PreparedViewState, ViewPlan} from '../ui/usePreparedView';
import * as Effect from 'effect/Effect';
import {catalogVersion} from '../downloads/library';
import {afterTask} from '../core/preparation';
import {useServices} from '../ui/Application';
import {PreviewFrames} from './previews';
import {captureRobotPreview} from '../robots/robot-preview-frame';

export const modelView: ViewPlan<string> = (id, firstFrame) => ({
  content: afterTask([catalogVersion], () => Effect.succeed(id)),
  ready: firstFrame,
});

const identity = (id: string) => id;

// Robot and device cards animate the actual renderer back to the directory.
export function useModelStage(view: PreparedViewState<string>, surface = identity, preview?: string | null) {
  const frames = useServices().read(PreviewFrames);
  const stage = useRef<HTMLDivElement>(null);
  const [retained, setRetained] = useState<{id: string; left: number; top: number; width: number; height: number} | null>(null);
  const id = view.content ?? retained?.id ?? preview ?? null;
  const preparation = view.content ? view.preparation : undefined;

  useEffect(() => {
    const retain = (event: Event) => {
      const {detail} = event as CustomEvent<{id: string; active: boolean}>;
      if (!detail.active) {
        setRetained(previous => previous && surface(previous.id) === detail.id ? null : previous);
        return;
      }
      if (!id || detail.id !== surface(id)) return;
      const rect = stage.current?.getBoundingClientRect();
      setRetained(rect
        ? {id, left:rect.left, top:rect.top, width:rect.width, height:rect.height}
        : null);
    };
    document.addEventListener('robot-motion-retain', retain);
    return () => document.removeEventListener('robot-motion-retain', retain);
  }, [id, surface]);

  const ready = useCallback(() => {
    const canvas = stage.current?.querySelector<HTMLCanvasElement>('canvas[data-ready="true"]');
    if (id && canvas) captureRobotPreview(frames, surface(id), canvas);
    preparation?.onReady();
  }, [id, surface, preparation, frames]);

  // A thumbnail renderer can already be ready when its card is clicked.
  useEffect(() => {
    if (!preparation || !stage.current?.querySelector('canvas[data-ready="true"]')) return;
    const frame = requestAnimationFrame(ready);
    return () => cancelAnimationFrame(frame);
  }, [preparation, ready]);

  return {id, stage, retained, ready, preparation};
}

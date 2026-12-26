/// <reference types="vite/client" />
import type { VisualModel } from '../api';
import { coverName } from './covers';
import {useCovers} from './useCovers';
import { hosted } from './peer';
import { localThumbnails } from './local-thumbnails';

type Model = Pick<VisualModel, 'url' | 'poster'>;
export function useThumbnail(visual?: Model | null) {
  const covers = useCovers();
  if (!visual) return undefined;
  const name = coverName(visual.url);
  if (!hosted) return localThumbnails['./thumbnails/' + name] || visual.poster || undefined;
  const fromPoster = coverName(visual.poster);
  if (name && covers[name]) return covers[name];
  if (fromPoster && covers[fromPoster]) return covers[fromPoster];
  if (name?.startsWith('infantry-')) return covers['infantry.webp'];
  return undefined;
}

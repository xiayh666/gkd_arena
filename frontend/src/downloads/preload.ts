import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {BrowserIndex, indexLayer} from './browserIndex';
import {ResourceLink, resourceLayer} from './connection';
import {PosterService, createPosters} from './covers';

// The public entry can warm the index and covers before the authorized
// workspace chunk arrives. None of the local download code is loaded here.
export type ResourceHints = ResourceLink | BrowserIndex | PosterService;
const posterLayer = Layer.effect(PosterService, Effect.flatMap(ResourceLink, link => createPosters(link)));
export const resourceHints: Layer.Layer<ResourceHints> =
  Layer.provideMerge(Layer.merge(indexLayer(), posterLayer), resourceLayer);

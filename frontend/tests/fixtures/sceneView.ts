import * as Layer from 'effect/Layer';
import {launch} from '../../src/core/application';
import {modelAssetsLayer, type ModelAssets} from '../../src/downloads/loadModel';
import {resourceHints} from '../../src/downloads/preload';
import {browserResources} from '../../src/downloads/services';
import type {Application} from '../../src/core/application';

// Standalone WebGL probes have no React root and only need model reads.
export function openModels() {
  const layer = Layer.provide(modelAssetsLayer, Layer.provideMerge(browserResources, resourceHints));
  let close: () => Promise<void>;
  return new Promise<{consume: Application<ModelAssets>['consume']; close: () => Promise<void>}>((resolve, reject) => {
    close = launch(layer, app => resolve({consume: app.consume, close: () => close()}), reject);
  });
}

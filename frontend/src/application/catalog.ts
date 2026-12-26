import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {changes, type Changes} from '../core/changes';
import type {DeviceModel} from '../api';

// Confirmed changes only. A consumer that was not mounted reads a fresh
// directory on entry. Never replay a mutation to bring a subscriber up to date.
export type CatalogChange =
  | {readonly type: 'robots'}
  | {readonly type: 'models'; readonly models: DeviceModel[]}
  | {readonly type: 'model'; readonly model: DeviceModel};

export class CatalogUpdates extends Context.Service<CatalogUpdates, Changes<CatalogChange>>()('arena/CatalogUpdates') {}
export const catalogUpdatesLayer = Layer.effect(CatalogUpdates, changes<CatalogChange>());
export const robotChanged = Effect.flatMap(CatalogUpdates, updates => updates.publish({type:'robots'}));

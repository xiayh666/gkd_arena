import * as Context from 'effect/Context';

export type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// Access can throw even when retrieving the browser's Storage object.
// Defer it until a feature chooses its own policy for unavailable storage.
export class StorageAccess extends Context.Service<StorageAccess, {
  readonly device: () => StoragePort;
  readonly tab: () => StoragePort;
}>()('arena/StorageAccess') {}

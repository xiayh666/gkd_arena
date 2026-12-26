import * as Layer from 'effect/Layer';
import {ResourceLink} from './connection';
import {InstallationTransport, browserInstaller} from './installer';
import {DownloadService, downloadLayer} from './library';
import {SaveDestination, browserDestination} from './transfer';

export {ResourceLink, DownloadService, InstallationTransport, SaveDestination};
export type {ResourceHints} from './preload';
export type ResourceServices = DownloadService | InstallationTransport | SaveDestination;

// Each authorized workspace owns one queue. The authenticated link, covers
// and verified index already belong to the parent account scope.
export const browserResources: Layer.Layer<ResourceServices, never, ResourceLink> = Layer.mergeAll(
  browserDestination, browserInstaller, downloadLayer(),
);

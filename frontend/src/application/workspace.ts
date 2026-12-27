import * as Effect from 'effect/Effect';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import type {AccountGateway} from '../accounts/gateway';
import {WorkspaceTransport} from '../core/http';
import {Notices} from '../core/notices';
import type {StorageAccess} from '../core/storage';
import {ResourceLink, DownloadService, browserResources, type ResourceServices} from '../downloads/services';
import type {ResourceHints} from '../downloads/preload';
import {PreviewFrames, previewLayer} from '../models/previews';
import {ModelAssets, modelAssetsLayer} from '../downloads/loadModel';
import {RobotEdits, robotEditsLayer} from '../robots/editing';
import {hosted} from '../downloads/peer';
import {openWorkspaceTransport} from '../downloads/workspace';
import {CatalogUpdates, catalogUpdatesLayer} from './catalog';
import {DeviceUpdates, deviceUpdatesLayer} from '../vehicle/updates';
import {Navigation, navigationLayer} from './navigation';
import {WorkspaceSettings, settingsLayer} from './settings';
import {WorkbenchAccess, workbenchAccessLayer, WorkbenchHost, type Host} from './workbench';

export type Platform = AccountGateway | StorageAccess | Notices | ResourceHints;
export type WorkspaceServices = WorkspaceTransport | ResourceServices | WorkbenchHost | WorkbenchAccess | CatalogUpdates | DeviceUpdates | ModelAssets | PreviewFrames | RobotEdits | Navigation | WorkspaceSettings;
export type Services = Platform | WorkspaceServices;

// Construct both ports from the same connection. The public site only loads
// this module after admission. Directory polling is owned by the workbench,
// so opening account or download pages does not start a workbench.
const workspacePorts = Layer.provideMerge(Layer.mergeAll(
  modelAssetsLayer, previewLayer, robotEditsLayer, navigationLayer, settingsLayer, catalogUpdatesLayer, deviceUpdatesLayer,
  Layer.effect(WorkspaceTransport, openWorkspaceTransport),
  Layer.effect(WorkbenchHost, Effect.gen(function*() {
    const link = yield* ResourceLink;
    const notices = yield* Notices;
    const post = yield* FiberSet.makeRuntime();
    const notify: Host['notify'] = (message, severity) => {
      post(notices.post(message, severity));
    };
    return hosted ? {mode:'hosted' as const, link, notify}
      : {mode:'local' as const, hidden: () => document.hidden, notify};
  })),
), browserResources);
export const workspaceLayer = Layer.provideMerge(workbenchAccessLayer, workspacePorts);

// Start inventory before the desktop is painted without delaying its first
// render on IndexedDB. The standalone teaching bench never opens a library.
export const desktopLayer = Layer.provideMerge(Layer.effectDiscard(
  Effect.flatMap(DownloadService, library => Effect.forkScoped(library.initialize(true), {startImmediately:true})),
), workspaceLayer);

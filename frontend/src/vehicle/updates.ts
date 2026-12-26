import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import {changes, type Changes} from '../core/changes';

// Only the account scope crosses this channel. The receiving directory
// reads fresh public metadata from local storage under its own permissions.
export class DeviceUpdates extends Context.Service<DeviceUpdates, Changes<string>>()('arena/DeviceUpdates') {}
export const deviceUpdatesLayer = Layer.effect(DeviceUpdates, changes<string>());

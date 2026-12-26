import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {listen} from '../core/lifetime';
import {StorageAccess} from '../core/storage';
import {attempt} from '../core/tasks';
import {DirectoryHost, directoryLayer, type DirectoryPorts} from './directory';
import {listDevices, mountDevice, mountKey, removeDevice, saveDevice} from './registry';
import {DeviceUpdates} from './updates';

export function browserDirectory(scope: string, robots: readonly string[]) {
  const ports = Effect.gen(function*() {
    const storage = yield* StorageAccess;
    const updates = yield* DeviceUpdates;
    const changed = updates.publish(scope);
    return {
      list:listDevices(scope),
      bindings:attempt(() => new Map(robots.map(key => [key, storage.device().getItem(mountKey(scope,key)) ?? '']))),
      watch:refresh => Effect.gen(function*() {
        yield* updates.listen(owner => owner === scope ? Effect.sync(refresh) : Effect.void);
        yield* listen(window, 'focus', refresh);
        yield* listen(window, 'storage', refresh);
      }),
      bind:(robot, id) => Effect.tap(attempt(() => mountDevice(storage.device(), scope, robot, id)), () => changed),
      save:(device, input, previous) => Effect.tap(saveDevice(scope, device, input, previous), () => changed),
      remove:device => Effect.tap(removeDevice(scope, device), () => changed),
    } satisfies DirectoryPorts;
  });
  return Layer.provide(directoryLayer, Layer.effect(DirectoryHost, ports));
}

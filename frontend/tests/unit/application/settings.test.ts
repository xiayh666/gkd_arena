import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {expect, test, vi} from 'vitest';
import {WorkspaceSettings, settingsLayer} from '@/application/settings';
import {Notices, noticesLayer} from '@/core/notices';
import {StorageAccess, type StoragePort} from '@/core/storage';

function run(storage:() => StoragePort) {
  const platform = Layer.merge(noticesLayer, Layer.succeed(StorageAccess, {device:storage, tab:storage}));
  return Effect.runPromise(Effect.provide(Effect.gen(function*() {
    const settings = yield* WorkspaceSettings;
    const initial = settings.logLevel();
    yield* settings.setLogLevel('error');
    yield* settings.setLogLevel('error');
    return {initial, current:settings.logLevel(), notices:yield* (yield* Notices).snapshot};
  }), Layer.provideMerge(settingsLayer, platform)));
}

test('log preferences reject damaged values and survive workspace recreation', async () => {
  let raw = 'not a log level';
  const setItem = vi.fn((_:string, value:string) => {raw = value;});
  const storage = () => ({getItem:() => raw, setItem, removeItem:vi.fn()});
  expect(await run(storage)).toMatchObject({initial:'info', current:'error', notices:[]});
  expect(await run(storage)).toMatchObject({initial:'error', current:'error', notices:[]});
  expect(setItem).toHaveBeenCalledExactlyOnceWith('arena.console.log-level.v1','error');
});

test('a denied device store retains the in-memory choice and reports a single warning', async () => {
  const result = await run(() => {throw Error('restricted');});
  expect(result).toMatchObject({initial:'info', current:'error', notices:[{severity:'warning'}]});
});

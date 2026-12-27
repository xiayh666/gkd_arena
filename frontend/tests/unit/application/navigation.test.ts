import * as Effect from 'effect/Effect';
import {expect, test} from 'vitest';
import {Navigation, missingSelection, navigationLayer, routesFor} from '@/application/navigation';
import {directory} from '@/application/operations';
import {WorkspaceTransport} from '@/core/http';
import {catalog, workspace} from '../../fixtures/workspace';

test('menu pages and direct routes have a common grant and landing page', () => {
  const member = {access:'view' as const, disabled:false, owner:false};
  expect(routesFor(member)).toMatchObject({workspace:false, users:false, pages:['resources'], home:'/resources'});
  expect(routesFor({...member, owner:true}).pages).toEqual(['users','resources']);
  expect(routesFor({...member, access:'download'}).pages).toEqual(['settings','resources']);
  expect(routesFor({...member, access:'download', owner:true}).pages).toEqual(['users','settings','resources']);
  expect(routesFor({...member, access:'download', disabled:true}).pages).toEqual([]);
  expect(routesFor({...member, access:'pending'}).pages).toEqual([]);
  expect(routesFor({...member, disabled:true, owner:true}).pages).toEqual([]);
  expect(routesFor({...member, access:'workspace'})).toEqual(routesFor());
  expect(routesFor().pages).toEqual(['projects','robots','devices','settings','resources']);
});

test('a deep link waits for the directory and matches robot versions as well as names', async () => {
  const data = await Effect.runPromise(Effect.provideService(directory, WorkspaceTransport, {
    send:async path => Response.json(path.endsWith('/project') ? workspace : path.endsWith('/catalog') ? catalog
      : {projects:[{id:'alternate'}]}),
  }));
  expect(missingSelection(undefined, 'projects', 'wrong')).toBe(false);
  expect(missingSelection(data, 'projects', 'alternate')).toBe(false);
  expect(missingSelection(data, 'projects', workspace.id)).toBe(false);
  expect(missingSelection(data, 'projects', 'wrong')).toBe(true);
  expect(missingSelection(data, 'robots', 'infantry:1.0.0')).toBe(false);
  expect(missingSelection(data, 'robots', 'infantry:1.0.1')).toBe(true);
  expect(missingSelection(data, 'devices', catalog.device_models[0].name)).toBe(false);
  expect(missingSelection(data, 'devices', 'unknown-model')).toBe(true);
});

test('live guards compose and disappear with the project that owns them', async () => {
  await Effect.runPromise(Effect.provide(Effect.gen(function*() {
    const navigation = yield* Navigation;
    const leave = () => navigation.blocked('/projects/a', '/projects/b');
    const prompt = (title:string) => ({title, message:'', confirmLabel:'OK', confirm:Effect.void});
    let running = false;
    yield* Effect.scoped(Effect.gen(function*() {
      yield* navigation.guard(() => running ? prompt('stop first') : undefined);
      expect(leave()).toBeUndefined();
      running = true;
      expect(leave()?.title).toBe('stop first');
      expect(navigation.blocked('/projects/a','/projects/a')).toBeUndefined();
      yield* Effect.scoped(Effect.gen(function*() {
        yield* navigation.guard(() => prompt('save'));
        running = false;
        expect(leave()?.title).toBe('save');
      }));
      expect(leave()).toBeUndefined();
      running = true;
    }));
    expect(leave()).toBeUndefined();
  }), navigationLayer));
});

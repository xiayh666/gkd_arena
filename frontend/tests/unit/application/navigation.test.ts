import * as Effect from 'effect/Effect';
import {expect, test} from 'vitest';
import {Navigation, missingSelection, navigationLayer, routesFor, settingsPaths} from '@/application/navigation';
import {directory} from '@/application/operations';
import {WorkspaceTransport} from '@/core/http';
import {catalog, workspace} from '../../fixtures/workspace';

test.each(['view','download','workspace'] as const)('settings access and landing page for %s', access => {
  const workspace = access === 'workspace';
  const member = {access, disabled:false, owner:false};
  const pages = workspace ? ['projects','robots','devices'] : [];
  expect(routesFor(member)).toMatchObject({
    admitted:true, workspace, storage:access !== 'view', users:false,
    pages:[...pages,'settings'], home:workspace ? '/projects' : '/settings/resources',
  });
  expect(routesFor({...member, owner:true})).toEqual({
    ...routesFor(member), users:true, pages:[...pages,'users','settings'],
  });
  if (workspace) expect(routesFor(member)).toEqual(routesFor());
});

test('the three settings destinations have distinct links', () => {
  expect(settingsPaths).toEqual({storage:'/settings', console:'/settings/console', resources:'/settings/resources'});
});

test.each(['pending','view','download','workspace'] as const)('no grant for a disabled or pending %s account', access => {
  const blocked = {admitted:false, workspace:false, storage:false, users:false, pages:[], home:'/login'};
  expect(routesFor({access, disabled:true, owner:true})).toEqual(blocked);
  if (access === 'pending') expect(routesFor({access, disabled:false, owner:true})).toEqual(blocked);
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

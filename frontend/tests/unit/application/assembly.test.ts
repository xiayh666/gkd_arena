import * as Effect from 'effect/Effect';
import {expect, test} from 'vitest';
import {catalogResponse, projectResponse} from '@/application/contracts';
import {driveScene} from '../../fixtures/simulation';

test('assembly reads preserve frozen motor parameters and geometry without requiring a poster', () => {
  const {editor:{workspace}, catalog} = driveScene();
  expect(Effect.runSync(projectResponse(workspace))).toBe(workspace);
  expect(Effect.runSync(catalogResponse(catalog))).toBe(catalog);
  const copy = workspace.templates[1];
  Object.assign(copy.visual!, {geometry_revision:12});
  expect(Effect.runSync(Effect.flip(projectResponse(workspace)))._tag).toBe('InvalidResponse');
  Object.assign(catalog.robots[0].visual!, {geometry_revision:''});
  expect(Effect.runSync(Effect.flip(catalogResponse(catalog)))._tag).toBe('InvalidResponse');
});

test.each([
  {drive:{control_mode:'unknown'}},
  {drive:{control_mode:'velocity', servo:{velocity_ki:Infinity}}},
  {feedback:{master_id:'21'}},
])('the catalog and frozen snapshots validate the same motor fields (%j)', changes => {
  const {editor:{workspace}, catalog} = driveScene();
  Object.assign(workspace.templates[1].motors![0], changes);
  Object.assign(catalog.robots[0].motors[0], changes);
  expect(Effect.runSync(Effect.flip(projectResponse(workspace)))._tag).toBe('InvalidResponse');
  expect(Effect.runSync(Effect.flip(catalogResponse(catalog)))._tag).toBe('InvalidResponse');
});

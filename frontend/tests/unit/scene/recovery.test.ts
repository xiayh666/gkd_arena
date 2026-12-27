import {expect, test} from 'vitest';
import type {SceneDraft} from '@/api';
import {run} from '@/core/tasks';
import {importDocument, isDraftCache, sceneResponse} from '@/scene/contracts';
import {draftKey, sceneRecovery} from '@/scene/scene-source';
import {infantryScene} from '../../fixtures/simulation';

const store = () => {
  const map = new Map<string,string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, raw: string) => { map.set(key, raw); },
    removeItem: (key: string) => { map.delete(key); },
  };
};

test('restored scenes retain the original write precondition and account', async () => {
  const {editor:{saved, workspace, draft}} = infantryScene();
  const local = store();
  const source = sceneRecovery(draftKey(workspace, 'alice.'), true, () => local);
  const other = sceneRecovery(draftKey(workspace, 'bob.'), true, () => local);
  await run(source.remember(saved, {...draft, robots:[]}, true));
  const latest = {...saved, revision:'r2'};
  const first = await run(source.restore(workspace, latest));
  expect(first.saved.revision).toBe('r1');
  expect(first.draft.robots).toEqual([]);
  expect((await run(other.restore(workspace, latest))).saved).toBe(latest);
  await run(source.remember(latest, draft, false));
  expect((await run(source.restore(workspace, latest))).draft).toBe(latest.document);
});

test('unavailable tab storage cannot prevent reading the selected project', async () => {
  const {editor:{saved, workspace, draft}} = infantryScene();
  const source = sceneRecovery('key', true, () => {throw Error('storage unavailable');});
  await expect(run(source.selected(workspace))).resolves.toBe(workspace.loaded_scene);
  expect((await run(source.restore(workspace, saved))).draft).toEqual(draft);
  await expect(run(source.remember(saved, draft, true))).rejects.toThrow('storage unavailable');
});

test('v1 scenes keep legacy defaults and authored transforms across reads, imports and tab recovery', async () => {
  const {editor:{saved, workspace, draft}} = infantryScene();
  const local = store();
  const source = sceneRecovery('key', true, () => local);
  const transformed:SceneDraft = {
    ...draft, world:null,
    robots:[{...draft.robots[0], roll_rad:0.33, pitch_rad:-0.4, yaw_rad:1.1, scale:[2,2,2]}],
    objects:[{
      id:'crate', geometry:{kind:'box', size_m:[1,2,3]}, translation_m:[4,5,6],
      roll_rad:-0.33, pitch_rad:0.4, yaw_rad:-1.1, scale:[0.01,2,100], color:'#334455', mass_kg:1,
    }],
  };
  for (const document of [draft, transformed]) {
    const response = await run(sceneResponse({...saved, document}));
    expect(response.document).toEqual(document);
    const imported = await run(importDocument({format:'arena.scene.v1', document}));
    expect(imported.document).toEqual(document);
    await run(source.remember(saved, imported.document, true));
    expect((await run(source.restore(workspace, saved))).draft).toEqual(document);
  }
});

test('invalid rotations or scales cannot enter from a server, scene file or cached draft', async () => {
  const {editor:{saved, draft}} = infantryScene();
  const robot = draft.robots[0];
  const object = {id:'solid', translation_m:[0,0,0], yaw_rad:0, color:'#334455', mass_kg:null};
  for (const document of [
    {...draft, robots:[{...robot, roll_rad:Infinity}]},
    {...draft, robots:[{...robot, pitch_rad:NaN}]},
    {...draft, robots:[{...robot, scale:[2,2]}]},
    {...draft, robots:[{...robot, scale:[2,2,1]}]},
    {...draft, objects:[{...object, geometry:{kind:'box',size_m:[1,1,1]}, scale:[0,1,2]}]},
    {...draft, objects:[{...object, geometry:{kind:'sphere',radius_m:1}, scale:[1,1,2]}]},
    {...draft, objects:[{...object, geometry:{kind:'cylinder',radius_m:1,height_m:2}, scale:[1,2,2]}]},
  ]) {
    expect(isDraftCache({saved, draft:document})).toBe(false);
    await expect(run(sceneResponse({...saved, document}))).rejects.toMatchObject({_tag:'InvalidResponse'});
    await expect(run(importDocument({format:'arena.scene.v1', document})))
      .rejects.toMatchObject({_tag:'InvalidResponse'});
  }
});

test('an empty inspector id preserves the entire local edit but is invalid in saved scenes and imports', async () => {
  const {editor:{saved, workspace, draft}} = infantryScene();
  const local = store();
  const source = sceneRecovery('key', true, () => local);
  const edits: SceneDraft[] = [
    {...draft, ground_friction:0.6, robots:draft.robots.map(robot => ({...robot, id:''}))},
    {...draft, ground_friction:0.6, objects:[{
      id:'', geometry:{kind:'sphere', radius_m:0.2}, translation_m:[0,0,1], yaw_rad:0,
      color:'#112233', mass_kg:null,
    }]},
  ];
  for (const edit of edits) {
    await run(source.remember(saved, edit, true));
    expect((await run(source.restore(workspace, saved))).draft).toEqual(edit);
    await expect(run(sceneResponse({...saved, document:edit}))).rejects.toMatchObject({_tag:'InvalidResponse'});
    await expect(run(importDocument({format:'arena.scene.v1', document:edit})))
      .rejects.toMatchObject({_tag:'InvalidResponse'});
  }
});

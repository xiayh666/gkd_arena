import {expect, test} from 'vitest';
import type {SceneDraft} from '@/api';
import {run} from '@/core/tasks';
import {importDocument, sceneResponse} from '@/scene/contracts';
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

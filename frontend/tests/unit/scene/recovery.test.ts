import {expect, test} from 'vitest';
import {run} from '@/core/tasks';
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

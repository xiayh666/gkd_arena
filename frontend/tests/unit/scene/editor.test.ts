import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {WorkspaceTransport} from '@/core/http';
import {run} from '@/core/tasks';
import {sceneEditor, type SceneChange} from '@/scene/editor';
import {infantryScene} from '../../fixtures/simulation';

function fixture(dirty = false) {
  const {editor} = infantryScene();
  const events: SceneChange[] = [];
  const model = sceneEditor({
    ...editor, scoped: false,
    draft: dirty ? {...editor.draft, robots: []} : editor.draft,
  }, event => Effect.sync(() => { events.push(event); }));
  return {model, events, ...editor};
}

test('a failed refresh does not roll back a committed revision or submit it twice', async () => {
  const {model, events, saved, workspace} = fixture(true);
  const writes: string[] = [];
  const updated = {...saved, revision: 'r2', document: {...saved.document, robots: []}};
  const task = Effect.provideService(model.save, WorkspaceTransport, {
    async send(_, init = {}) {
      if (init.method === 'PUT') {
        writes.push(String(init.body));
        return Response.json(updated);
      }
      if (writes.length) throw Error('link lost');
      return Response.json(workspace);
    },
  });
  await expect(run(task)).rejects.toThrow('link lost');
  expect(events).toEqual([{type:'committed', value: updated}]);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0]).revision).toBe('r1');
});

test('refresh shares the current project while a scoped editor reads its own scene selection', async () => {
  const {model, events, workspace} = fixture();
  const send = vi.fn(async (_path: string) => Response.json(workspace));
  const transport = {send};
  const refresh = async (read: Parameters<typeof model.refreshFrom>[0]) =>
    run(Effect.provideService(model.refreshFrom(read), WorkspaceTransport, transport));
  await refresh(Effect.succeed(undefined));
  expect(events).toEqual([]);
  await refresh(Effect.succeed(workspace));
  expect(events).toEqual([{type:'refreshed', value:workspace}]);
  const other = {...workspace, id:'other'};
  await expect(refresh(Effect.succeed(other))).rejects.toThrow('运行场景已变更');
  expect(send).not.toHaveBeenCalled();
  const scoped = sceneEditor({...infantryScene().editor, scoped:true}, event => Effect.sync(() => { events.push(event); }));
  await run(Effect.provideService(scoped.refreshFrom(Effect.succeed({...workspace, loaded_scene:'another'})), WorkspaceTransport, transport));
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toBe('/api/v1/projects/' + workspace.id);
  expect(events).toEqual(Array(2).fill({type:'refreshed', value:workspace}));
});

test('an unexpected document identity fails before a draft reaches the editor', async () => {
  const {model, events, saved, workspace} = fixture();
  await expect(run(Effect.provideService(model.open('another'), WorkspaceTransport, {
    async send(path) { return Response.json(path.endsWith('/project') ? workspace : saved); },
  }))).rejects.toThrow('场景标识');
  expect(events).toEqual([]);
});

test('interruption after a stop request prevents the restart and any subsequent reads', async () => {
  const {model, workspace} = fixture();
  const signal = new AbortController();
  const send = vi.fn(async () => Response.json(workspace));
  const operate = vi.fn(() => Effect.sync(() => { signal.abort(); return true; }));
  const task = Effect.provideService(model.start(true, operate), WorkspaceTransport, {send});
  await expect(run(task, signal.signal)).rejects.toMatchObject({name:'AbortError'});
  expect(operate).toHaveBeenCalledExactlyOnceWith('scene/stop', '停止故障场景');
  expect(send).toHaveBeenCalledOnce();
});

test('a malformed scene cannot be restored and additional fields survive a valid response', async () => {
  const {model, events, saved, workspace} = fixture();
  const extended = {...saved, document: {...saved.document, extension: {enabled: true}}};
  const open = (response: unknown) => run(Effect.provideService(model.open(saved.key), WorkspaceTransport, {
    async send(path) { return Response.json(path.endsWith('/project') ? workspace : response); },
  }));
  await expect(open({...saved, document: {...saved.document, robots: [{translation_m:[1, 2]}]}}))
    .rejects.toMatchObject({_tag:'InvalidResponse'});
  expect(events).toEqual([]);
  await open(extended);
  expect(events).toEqual([{type:'selected', value: extended}]);
});

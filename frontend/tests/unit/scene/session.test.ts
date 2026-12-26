import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {expect, test, vi} from 'vitest';
import {WorkspaceTransport} from '@/core/http';
import {Notices, noticesLayer} from '@/core/notices';
import {StorageAccess, type StoragePort} from '@/core/storage';
import {SaveDestination} from '@/downloads/transfer';
import {sceneLayer, SceneSession} from '@/scene/session';
import {startApplication, value} from '../../fixtures/application';
import {fixtureWorkbench} from '../../fixtures/workbench';
import {infantryScene} from '../../fixtures/simulation';

const {editor} = infantryScene();
const {saved, workspace} = editor;
const source = {...editor, scoped:false};

async function setup(send: WorkspaceTransport['Service']['send']) {
  const records = new Map<string,string>();
  const store: StoragePort = {
    getItem:key => records.get(key) ?? null, setItem:(key, raw) => { records.set(key, raw); },
    removeItem:key => { records.delete(key); },
  };
  const inputs = Layer.mergeAll(fixtureWorkbench(), noticesLayer, Layer.succeed(WorkspaceTransport, {send}),
    Layer.succeed(StorageAccess, {tab:() => store, device:() => store}),
    Layer.succeed(SaveDestination, {save:() => Effect.void}));
  const root = await startApplication(Layer.provideMerge(sceneLayer(source), inputs));
  const scene = root.app.read(SceneSession);
  const read = <A>(effect: Effect.Effect<A>) => value(root.app, effect);
  return {...root, scene, read, records, notices:root.app.read(Notices).snapshot};
}

test('one save, a more recent edit and a failed refresh preserve both the receipt and recovery draft', async () => {
  let reply!: (response:Response) => void, writes = 0;
  const f = await setup(async (_, options) => {
    if (options?.method === 'PUT') {
      writes++;
      return new Promise<Response>(resolve => { reply = resolve; });
    }
    if (writes) throw Error('refresh unavailable');
    return Response.json(workspace);
  });
  try {
    const first = {...saved.document, robots:[]};
    await f.read(f.scene.setDraft(first));
    const pending = f.read(f.scene.save);
    await vi.waitFor(() => expect(writes).toBe(1));
    await f.read(f.scene.save);
    const newer = {...first, id:'newer'};
    await f.read(f.scene.setDraft(newer));
    reply(Response.json({...saved, revision:'r2', document:first}));
    await pending;
    expect(writes).toBe(1);
    const state = await f.read(f.scene.snapshot);
    expect(state).toMatchObject({working:false, dirty:true, draft:newer, saved:{revision:'r2'}});
    expect(JSON.parse([...f.records.values()][0])).toMatchObject({draft:newer, saved:{revision:'r2'}});
    expect(await f.read(f.notices)).toMatchObject([{message:'refresh unavailable', severity:'error'}]);
    await f.read(f.scene.undo);
    expect((await f.read(f.scene.snapshot)).dirty).toBe(false);
    expect(f.records.size).toBe(0);
  } finally { await f.close(); }
});

test('a selection reply cannot replace an edit received while it was loading', async () => {
  let reply!: (response:Response) => void;
  const f = await setup(async path => path.endsWith('/project') ? Response.json(workspace)
    : new Promise<Response>(resolve => { reply = resolve; }));
  try {
    const opening = f.read(f.scene.open('another'));
    await vi.waitFor(() => expect(reply).toBeTypeOf('function'));
    await f.read(f.scene.setDraft({...saved.document, id:'local'}));
    reply(Response.json({...saved, key:'another', document:{id:'another', robots:[]}}));
    expect(await opening).toBeUndefined();
    expect(await f.read(f.scene.snapshot)).toMatchObject({working:false, dirty:true, draft:{id:'local'}});
    expect(await f.read(f.notices)).toMatchObject([{severity:'warning'}]);
    expect(f.records.size).toBe(1);
  } finally { await f.close(); }
});

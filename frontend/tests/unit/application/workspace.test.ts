import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {expect, test, vi} from 'vitest';
import {CatalogUpdates, catalogUpdatesLayer} from '@/application/catalog';
import {Workbench, WorkbenchHost, sharedWorkbench, workbenchAccessLayer} from '@/application/workbench';
import {activateIn, type Preparation} from '@/core/activation';
import {exchange, WorkspaceTransport} from '@/core/http';
import {Notices, noticesLayer} from '@/core/notices';
import {afterTask, task, when} from '@/core/preparation';
import {StorageAccess} from '@/core/storage';
import {resourceLayer} from '@/downloads/connection';
import {DownloadService, downloadLayer} from '@/downloads/library';
import {SaveDestination} from '@/downloads/transfer';
import {openProject} from '@/projects/open';
import {addRobot} from '@/robots/assembly';
import {SceneSession, sceneLayer} from '@/scene/session';
import type {SceneSource} from '@/scene/scene-source';
import {mount, startApplication, value} from '../../fixtures/application';
import {catalog, sceneDocument, workspace} from '../../fixtures/workspace';

function fixture(send: WorkspaceTransport['Service']['send']) {
  const records = new Map<string,string>();
  const tab = () => ({
    getItem:(key:string) => records.get(key) ?? null,
    setItem:(key:string, raw:string) => { records.set(key, raw); },
    removeItem:(key:string) => { records.delete(key); },
  });
  const unsubscribe = vi.fn(), subscribe = vi.fn(() => unsubscribe), saved = vi.fn();
  const ports = Layer.mergeAll(
    Layer.succeed(WorkspaceTransport, {send}),
    Layer.succeed(StorageAccess, {tab, device:tab}),
    Layer.succeed(SaveDestination, {save:(_file, name) => Effect.sync(() => { saved(name); })}),
    Layer.succeed(WorkbenchHost, {mode:'hosted', link:{snapshot:() => 'connected', subscribe}, notify:vi.fn()}),
    Layer.provide(downloadLayer([]), resourceLayer),
    noticesLayer, catalogUpdatesLayer,
  );
  return {layer:Layer.provideMerge(workbenchAccessLayer, ports), records, subscribe, unsubscribe, saved};
}

function reply(path: string) {
  return Response.json(path.endsWith('/catalog') ? catalog : path.endsWith('/directory')
    ? {projects:[{id:workspace.id}]} : path.includes('/scenes/') ? sceneDocument : workspace);
}

test('one workspace owns the directory, preparation gates, scene, history, messages and export', async () => {
  const send = vi.fn(async (path: string) => reply(path));
  const f = fixture(send);
  const root = await startApplication(f.layer);
  try {
    expect(send).not.toHaveBeenCalled();
    const page = await mount(root.app, sharedWorkbench);
    const bench = page.app.read(Workbench);
    await vi.waitFor(async () => expect((await value(root.app, bench.snapshot)).directory?.project.id).toBe(workspace.id));
    const library = root.app.read(DownloadService);
    const current = library.packs, next = current.slice();
    library.accept(1, 'before', current);
    const onPublish = vi.fn(), onCancel = vi.fn();
    let editor!: SceneSource, gate!: Preparation, allow = false, notify!: () => void;
    const exit = activateIn(root.app.observe, frame => {
      const permit = when(() => allow, check => { notify = check; return () => {}; });
      return openProject({id:workspace.id, activeProjectId:workspace.id, prefix:'alice.'},
        task(Effect.succeed('headless')), afterTask([frame, permit], () => Effect.void));
    }, {
      waiting: callbacks => { gate = callbacks; },
      stage: content => { editor = content.initial; }, publish:onPublish, cancel:onCancel,
    });
    await vi.waitFor(() => expect(editor?.saved.key).toBe(sceneDocument.key));
    expect(editor.scoped).toBe(false);
    expect(send.mock.calls.filter(([path]) => path.endsWith('/project'))).toHaveLength(2);
    library.accept(1, 'after', next);
    expect(library.packs).toBe(current);
    gate.onReady();
    expect(onPublish).not.toHaveBeenCalled();
    allow = true;
    notify();
    await vi.waitFor(() => expect(onPublish).toHaveBeenCalledOnce());
    const view = await mount(root.app, sceneLayer(editor));
    const scene = view.app.read(SceneSession);
    expect(f.subscribe).toHaveBeenCalledOnce();
    expect(send.mock.calls.filter(([path]) => path.endsWith('/catalog'))).toHaveLength(1);
    await value(view.app, scene.applyEdit(0, {type:'remove', id:'robot-a'}));
    expect((await value(view.app, scene.snapshot)).dirty).toBe(true);
    expect(f.records.has('alice.arena.scene.draft.v1.' + workspace.id)).toBe(true);
    await value(view.app, scene.exportFile);
    expect(f.saved).toHaveBeenCalledExactlyOnceWith(workspace.id + '.arena.json');
    await value(view.app, scene.open('another'));
    expect(await value(root.app, root.app.read(Notices).snapshot)).toMatchObject([{severity:'warning'}]);
    await value(view.app, scene.undo);
    expect(f.records.size).toBe(0);
    page.release();
    expect(f.unsubscribe).not.toHaveBeenCalled();
    await value(view.app, scene.retry);
    expect(send.mock.calls.filter(([path]) => path.endsWith('/project'))).toHaveLength(3);
    view.release();
    exit();
    await vi.waitFor(() => expect(f.unsubscribe).toHaveBeenCalledOnce());
    expect(library.packs).toBe(next);
    expect(onCancel).not.toHaveBeenCalled();
  } finally { await root.close(); }
  expect(root.defects).toEqual([]);
});

test('a model receipt wins over an earlier catalog read, a confirmed robot write reloads only the active workbench', async () => {
  let respond!: (response:Response) => void;
  let requests = 0;
  const f = fixture(async path => path.endsWith('/catalog') && ++requests === 1
    ? new Promise<Response>(resolve => { respond = resolve; }) : reply(path));
  const root = await startApplication(f.layer);
  try {
    const one = await mount(root.app, sharedWorkbench);
    const two = await mount(root.app, sharedWorkbench);
    expect(one.app.read(Workbench)).toBe(two.app.read(Workbench));
    const updates = root.app.read(CatalogUpdates);
    const changed = {...catalog.device_models[0], name:'changed'};
    await value(root.app, updates.publish({type:'models', models:[changed]}));
    respond(reply('/catalog'));
    const snapshot = one.app.read(Workbench).snapshot;
    await vi.waitFor(async () => expect((await value(root.app, snapshot)).directory?.catalog.device_models).toEqual([changed]));
    expect(requests).toBe(1);
    await value(root.app, addRobot([], 'new-robot', '1', {kind:'blank'}));
    await vi.waitFor(() => expect(requests).toBe(2));
    one.release();
    two.release();
    await vi.waitFor(() => expect(f.unsubscribe).toHaveBeenCalledOnce());
    await value(root.app, updates.publish({type:'robots'}));
    expect(requests).toBe(2);
    const reopened = await mount(root.app, sharedWorkbench);
    expect(reopened.app.read(Workbench)).not.toBe(one.app.read(Workbench));
    expect(requests).toBe(3);
  } finally { await root.close(); }
  expect(root.defects).toEqual([]);
});

test('application shutdown aborts shared directory jobs and editor requests before disconnecting', async () => {
  const signals: AbortSignal[] = [];
  const f = fixture(async (_path, init) => {
    signals.push(init!.signal!);
    return new Promise<Response>(() => {});
  });
  const root = await startApplication(f.layer);
  const page = await mount(root.app, sharedWorkbench);
  const pending = page.app.execute(exchange('fixture/slow'));
  await vi.waitFor(() => expect(signals).toHaveLength(4));
  await root.close();
  const exit = await pending;
  expect(exit._tag === 'Failure' && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  expect(signals.every(signal => signal.aborted)).toBe(true);
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(root.defects).toEqual([]);
});

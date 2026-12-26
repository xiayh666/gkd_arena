import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberHandle from 'effect/FiberHandle';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type {Catalog, SceneDocument} from '../api';
import {listen} from '../core/lifetime';
import {Notices} from '../core/notices';
import {StorageAccess} from '../core/storage';
import {attempt, fromPromise, poll} from '../core/tasks';
import {desktopClient, DesktopOffline, type DesktopSend, type Snapshot} from './desktop-webots';

export class DesktopHost extends Context.Service<DesktopHost, {
  send:DesktopSend;
  focus:EventTarget;
  visibility:EventTarget;
  hidden:() => boolean;
}>()('arena/DesktopHost') {}

type Job = 'starting' | 'stopping' | 'program';
type Selection = Pick<SceneDocument, 'key' | 'revision'>;
export interface DesktopState {
  snapshot?:Snapshot;
  control:(path:string, options:RequestInit) => Effect.Effect<Response, Error>;
  available?:boolean;
  pending?:Job;
  catalog?:Catalog;
  run?:string;
  own:boolean;
  dialog:boolean;
  probing:boolean;
}
export const idleDesktop: DesktopState = {
  own:false, dialog:false, probing:false,
  control:() => Effect.fail(Error('当前场景没有绑定本机仿真。')),
};
const remembered = 'arena.desktop.connected.v1';
const switched = () => Effect.fail(Error('本机仿真已切换，请核对当前场景。'));

const makeSession = (project:string) => Effect.gen(function*() {
  const host = yield* DesktopHost;
  const client = desktopClient(host.send);
  const notices = yield* Notices;
  const storage = yield* StorageAccess;
  const state = yield* SubscriptionRef.make(idleDesktop);
  const current = () => SubscriptionRef.getUnsafe(state);
  const patch = (values:Partial<DesktopState>) => SubscriptionRef.update(state, before => ({...before, ...values}));
  const catalog = yield* FiberHandle.makeRuntime<never>();
  const reads = yield* FiberHandle.makeRuntime<never>();
  const commands = yield* FiberHandle.makeRuntime<never>();
  let enabled = yield* attempt(() => storage.device().getItem(remembered) === 'yes')
    .pipe(Effect.catch(() => Effect.succeed(false)));
  let selection:Selection | undefined;
  let release: (() => void) | undefined;
  let closed = false;

  // Ownership lets the editor stop an observed run even after an edit.
  // Control and catalog access also require an online, clean revision match.
  const reconcile = (change:Partial<DesktopState>) => Effect.gen(function*() {
    if (closed) return;
    const before = current();
    const {snapshot, available} = {...before, ...change};
    const binding = snapshot?.binding;
    const own = binding?.project === project;
    const run = own && available && binding.key === selection?.key && binding.revision === selection.revision
      ? binding.run : undefined;
    if (run === before.run) return yield* patch({...change, own});
    release?.();
    const attachment = run ? client.attach(run) : undefined;
    release = attachment?.close;
    yield* patch({...change, own, run, catalog:undefined, control:attachment?.request ?? idleDesktop.control});
    catalog(run ? client.catalog(run).pipe(Effect.matchEffect({
      onSuccess: data => patch({catalog:data}),
      onFailure: () => notices.post('无法读取本机机器人定义，请重新连接。', 'warning'),
    })) : Effect.void);
  });
  const select = (saved:Selection | undefined) => Effect.suspend(() => {
    selection = saved;
    return reconcile({});
  });

  // An explicit check supersedes an automatic read. A slow automatic read
  // must expire before the next poll can start, including on focus changes.
  const read = client.status.pipe(Effect.matchEffect({
    onSuccess: snapshot => Effect.gen(function*() {
      yield* reconcile({snapshot, available:true});
      if (!enabled) {
        enabled = true;
        yield* attempt(() => storage.device().setItem(remembered, 'yes')).pipe(Effect.ignore);
      }
      return snapshot;
    }),
    onFailure: () => Effect.as(reconcile({available:false}), undefined),
  }));
  const refresh = () => { if (!closed && enabled && !host.hidden()) reads(read, {onlyIfMissing:true}); };
  const probe = Effect.gen(function*() {
    const snapshot = yield* Fiber.join(reads(read));
    if (!snapshot) return yield* Effect.fail(new DesktopOffline());
    return snapshot;
  });
  const connect = Effect.fn('Desktop.connect')(function*() {
    if (closed || current().pending || current().probing) return;
    yield* patch({probing:true});
    yield* probe.pipe(
      Effect.matchEffect({
        onSuccess: () => Effect.andThen(patch({dialog:false}), notices.post('已连接本机 Webots 服务。', 'success')),
        onFailure: () => patch({dialog:true}),
      }),
      Effect.ensuring(patch({probing:false})),
    );
  });
  const verify = (expected:DesktopState['control']) => Effect.gen(function*() {
    const {run, control} = current();
    if (!run || control !== expected) return yield* switched();
    yield* probe;
    if (current().control !== expected) return yield* switched();
    return run;
  });

  // A stop can interrupt startup. No polling path ever submits a write.
  const perform = (job:Job, task:Effect.Effect<void, Error>) => Effect.gen(function*() {
    const {pending, probing} = current();
    if (closed || probing || (pending && !(job === 'stopping' && pending === 'starting'))) return;
    yield* patch({pending:job});
    yield* Fiber.await(commands(task.pipe(Effect.catch(error => error instanceof DesktopOffline
      ? patch({dialog:true}) : notices.post(error.message || '本机仿真操作失败', 'error')))));
    if (closed || current().pending !== job) return;
    yield* patch({pending:undefined});
    if (enabled) reads(read);
  });
  const end = (run:string) => Effect.flatMap(client.stop(run), op => client.wait(run, op));
  const start = (prepare:() => Promise<SceneDocument | undefined>) => perform('starting', Effect.gen(function*() {
    const observed = current().snapshot;
    const fresh = yield* probe;
    if (fresh.binding) {
      if (fresh.binding.project !== project || observed?.binding?.run !== fresh.binding.run ||
          observed.scene.phase !== 'failed' || fresh.scene.phase !== 'failed') {
        return yield* Effect.fail(Error('本机已有仿真，请在项目「' + fresh.binding.project + '」停止后再启动。'));
      }
      yield* end(fresh.binding.run);
    }
    const doc = yield* fromPromise(prepare);
    if (!doc) return;
    const op = yield* client.start(project, doc);
    const started = yield* probe;
    if (started.binding?.run !== op.id || started.binding.project !== project ||
        started.binding.key !== doc.key || started.binding.revision !== doc.revision) return yield* switched();
    yield* client.wait(op.id, op);
    yield* notices.post('本机 Webots 已启动。', 'success');
  }));
  const stop = (expected?:string) => perform('stopping', Effect.gen(function*() {
    if (!expected || !current().own) return yield* Effect.fail(Error('此项目没有运行中的本机仿真。'));
    if (current().snapshot?.binding?.run !== expected) return yield* switched();
    yield* end(expected);
    yield* notices.post('本机 Webots 已停止。', 'success');
  }));
  const program = (expected:DesktopState['control'], path:string, label:string) => perform('program', Effect.gen(function*() {
    const run = yield* verify(expected);
    const op = yield* client.program(run, path);
    yield* client.wait(run, op);
    yield* notices.post(label + '：完成', 'success');
  }));

  yield* listen(host.focus, 'focus', refresh);
  yield* listen(host.visibility, 'visibilitychange', refresh);
  yield* Effect.addFinalizer(() => Effect.sync(() => { closed = true; release?.(); }));
  yield* Effect.forkScoped(poll(Effect.sync(refresh), 1800), {startImmediately:true});
  return {
    changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state),
    select, connect, start, stop, program, setDialog:(dialog:boolean) => patch({dialog}),
    checkRuntime:(expected:DesktopState['control']) => Effect.suspend(() => {
      const {pending, probing} = current();
      return pending || probing ? Effect.fail(Error('请等待当前仿真操作完成。')) : Effect.asVoid(verify(expected));
    }),
  };
});

export class DesktopSession extends Context.Service<DesktopSession, Effect.Success<ReturnType<typeof makeSession>>>()('arena/DesktopSession') {}
export const desktopSession = (project:string) => Layer.effect(DesktopSession, makeSession(project));
export const browserWebots = (project:string) => Layer.provide(desktopSession(project), Layer.sync(DesktopHost, () => ({
  send:(url, options) => fetch(url, options), focus:window, visibility:document, hidden:() => document.hidden,
})));

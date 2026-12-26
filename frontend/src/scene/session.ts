import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Semaphore from 'effect/Semaphore';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {Workbench, sharedWorkbench} from '../application/workbench';
import {WorkspaceTransport} from '../core/http';
import {Notices} from '../core/notices';
import {StorageAccess} from '../core/storage';
import {SaveDestination} from '../downloads/transfer';
import {offlineEditor} from '../simulation/engine';
import {applyEdit, EditIssue, type SceneClipboard, type SceneEdit} from './edits';
import {editorFlags, sceneEditor, SceneWarning, type SceneChange} from './editor';
import {historyOf, revise, type DraftChange, type HistoryAction} from './history';
import {draftKey, sceneRecovery, type SceneSource} from './scene-source';

export function initialScene(source: SceneSource) {
  const {workspace, saved, draft} = source;
  return {
    workspace, saved, history: historyOf(draft), draft: draft as typeof draft | null,
    ...editorFlags({workspace, saved, draft}),
    clipboard:null as SceneClipboard | null, generation:0, working:false,
  };
}
type State = ReturnType<typeof initialScene>;

const makeSession = (source: SceneSource) => Effect.gen(function*() {
  const bench = yield* Workbench;
  const {scoped} = source;
  const workspace = yield* WorkspaceTransport;
  const storage = yield* StorageAccess;
  const notices = yield* Notices;
  const files = yield* SaveDestination;
  const recovery = sceneRecovery(source.cacheKey ?? draftKey(source.workspace), scoped, storage.tab);
  const state = yield* SubscriptionRef.make(initialScene(source));
  const slot = yield* Semaphore.make(1);
  let warned = false;

  // Commit the in-memory snapshot and its recovery record in the same order.
  // An unavailable tab store does not make the document read-only.
  const remember = ({draft, saved, dirty}: State) => !draft ? Effect.void :
    Effect.matchEffect(recovery.remember(saved, draft, dirty), {
      onSuccess: () => { warned = false; return Effect.void; },
      onFailure: () => {
        if (warned || !dirty) return Effect.void;
        warned = true;
        return notices.post('当前标签页无法保留草稿，请在离开前保存或导出场景。', 'warning');
      },
    });
  const commit = (before:State, next:State) => {
    if (before.history === next.history && before.workspace === next.workspace && before.saved === next.saved)
      return Effect.succeed(next);
    const {workspace, saved, history:{present:draft}} = next;
    const after = {...next, draft, ...editorFlags({workspace, saved, draft})};
    return Effect.as(remember(after), after);
  };
  const change = (f: (value:State) => State) =>
    SubscriptionRef.updateEffect(state, before => commit(before, f(before)));
  // Resolve the target, ID, clipboard and history against one live snapshot.
  // A menu retained across scene switches cannot mutate the new document.
  const apply = (generation:number, action:SceneEdit) => SubscriptionRef.modifyEffect(state, before => Effect.gen(function*() {
    if (generation !== before.generation || !before.draft)
      return yield* Effect.fail(new EditIssue({message:'场景已切换，请重新选择。'}));
    if (before.working && action.type !== 'copy')
      return yield* Effect.fail(new EditIssue({message:'请等待当前场景操作完成。'}));
    const result = yield* applyEdit(before.draft, before.workspace.templates, before.clipboard, action);
    const history = revise(before.history, {type:'edit', value:result.draft});
    const after = yield* commit(before, {...before, history, clipboard:result.clipboard});
    return [result, after] as const;
  })).pipe(Effect.catch(issue => Effect.as(notices.post(issue.message, 'warning'), undefined)));
  const edit = (action: HistoryAction) => change(before => {
    const history = revise(before.history, action);
    return history === before.history ? before : {...before, history};
  });

  // A receipt advances the precondition, even when a follow-up read fails.
  // An edit made while awaiting it still belongs to the newer local draft.
  const publish = (input: State) => (event: SceneChange) => Effect.gen(function*() {
    if (event.type === 'selected' && SubscriptionRef.getUnsafe(state).history !== input.history)
      return yield* Effect.fail(new SceneWarning({message:'场景已编辑，保留当前草稿。'}));
    yield* change(before => {
      switch (event.type) {
        case 'selected':
          return {...before, generation:before.generation + 1, saved:event.value, history:historyOf(event.value.document)};
        case 'committed':
          return {...before, saved:event.value, history:before.history === input.history
            ? {...before.history, present:event.value.document} : before.history};
        case 'refreshed':
        case 'loaded':
          return {...before, workspace:event.value};
      }
    });
    if (event.type === 'loaded') yield* bench.invalidate;
  });
  const commands = (input: State) => sceneEditor({...input, scoped}, publish(input));
  const busy = (working: boolean) => SubscriptionRef.update(state, current => ({...current, working}));
  const submit = <A>(run: (editor: ReturnType<typeof commands>) => Effect.Effect<A, Error, WorkspaceTransport>,
                     message?: string) => slot.withPermitsIfAvailable(1)(Effect.acquireUseRelease(
    busy(true),
    () => Effect.gen(function*() {
      const result = yield* run(commands(yield* SubscriptionRef.get(state))).pipe(
        Effect.provideService(WorkspaceTransport, workspace),
      );
      if (message) yield* notices.post(message, 'success');
      return result;
    }),
    () => busy(false),
  )).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.catch(error => Effect.as(notices.post(error.message, error instanceof SceneWarning ? 'warning' : 'error'), undefined)),
  );

  yield* remember(yield* SubscriptionRef.get(state));
  return {
    changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state),
    applyEdit:apply,
    setDraft: (value: DraftChange) => edit({type:'edit', value}),
    undo:edit({type:'undo'}), redo:edit({type:'redo'}),
    save:submit(editor => editor.save, offlineEditor ? '场景已保存在此浏览器。' : scoped ? '场景已保存。' : '场景已保存，加载后可启动。'),
    retry:submit(editor => editor.refreshFrom(bench.refresh)),
    open:(key: string) => submit(editor => Effect.as(editor.open(key), true)),
    load:(key?: string) => submit(editor => editor.load(key), '已加载保存的场景。'),
    validate:submit(editor => editor.validate, '场景校验通过。'),
    discard:submit(editor => editor.discard, '已放弃未保存修改，并读取最新保存版本。'),
    prepare:submit(editor => editor.prepare),
    start:(restart: boolean) => submit(editor => editor.start(restart, bench.operate)),
    run:(path: string, label: string) => submit(editor => editor.runOperation(path, label, bench.operate)),
    verify: Effect.flatMap(SubscriptionRef.get(state), input => Effect.provideService(commands(input).verify, WorkspaceTransport, workspace)),
    create:(id: string, from?: string | null) => submit(editor => editor.create(id, from)),
    importFile:(file: File) => Effect.gen(function*() {
      if (!offlineEditor) return false;
      const id = yield* submit(editor => editor.importFile(file));
      if (id) yield* notices.post('已导入 ' + id + '，保存后会加入场景列表。', 'success');
      return !!id;
    }),
    exportFile: Effect.gen(function*() {
      const {draft} = yield* SubscriptionRef.get(state);
      if (!draft) return;
      const blob = new Blob([JSON.stringify({format:'arena.scene.v1', document:draft}, null, 2)], {type:'application/json'});
      yield* files.save(blob, draft.id + '.arena.json').pipe(Effect.catch(error => notices.post(error.message, 'error')));
    }),
  };
});

export class SceneSession extends Context.Service<SceneSession, Effect.Success<ReturnType<typeof makeSession>>>()('arena/SceneSession') {}
export const sceneLayer = (source: SceneSource) => Layer.provide(
  Layer.effect(SceneSession, makeSession(source)), sharedWorkbench,
);

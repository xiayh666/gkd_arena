import {equals} from 'effect/Equal';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type {SceneDocument, SceneDraft, Workspace} from '../api';
import {runtimeStatus} from '../application/operations';
import type {Workbench} from '../application/workbench';
import {sceneCommands} from './scene-commands';

type Operate = Workbench['Service']['operate'];

export interface EditorState {
  workspace: Workspace;
  scoped: boolean;
  saved: SceneDocument;
  draft: SceneDraft | null;
}

export type SceneChange =
  | {type: 'selected' | 'committed'; value: SceneDocument}
  | {type: 'refreshed' | 'loaded'; value: Workspace};

export class SceneWarning extends Data.TaggedError('SceneWarning')<{message: string}> {}
const warn = (message: string) => Effect.fail(new SceneWarning({message}));
const changed = () => Effect.fail(Error('运行场景已变更，请核对加载版本后再操作。'));
const matches = (project: Workspace, doc: SceneDocument) =>
  project.loaded_scene === doc.key && project.loaded_revision === doc.revision;

export function editorFlags({workspace, saved, draft}: Omit<EditorState, 'scoped'>) {
  return {
    dirty: !!draft && (!saved.revision || !equals(draft, saved.document)),
    applied: !!saved.revision && matches(workspace, saved),
  };
}

// Each command sees one immutable input snapshot. Emit a confirmed revision
// immediately, even when a later refresh, validation or start fails.
export function sceneEditor(state: EditorState, publish: (change: SceneChange) => Effect.Effect<void, SceneWarning>) {
  const {workspace, saved, draft, scoped} = state;
  const api = sceneCommands(workspace.id, scoped);
  const {dirty, applied} = editorFlags(state);
  const clean = dirty ? warn('请先保存或放弃当前场景修改。') : Effect.void;
  const select = (value: SceneDocument) => publish({type: 'selected', value});
  const refresh = (loaded = false) => Effect.flatMap(api.project, value =>
    publish({type: loaded ? 'loaded' : 'refreshed', value}));
  // The directory already reads the active project. A scoped editor has
  // its own scene selection, even when both endpoints name the same project.
  const refreshFrom = (read: Workbench['Service']['refresh']) => Effect.gen(function*() {
    const active = yield* read;
    if (!active) return;
    if (scoped) return yield* refresh();
    if (active.id === workspace.id) return yield* publish({type:'refreshed', value:active});
    return yield* changed();
  });
  const verify = Effect.gen(function*() {
    const current = yield* api.project;
    if (current.loaded_scene !== workspace.loaded_scene || current.loaded_revision !== workspace.loaded_revision) {
      yield* publish({type: 'loaded', value: current});
      return yield* changed();
    }
  });
  const persist = (document: SceneDraft) => Effect.tap(api.save(saved, document), value =>
    publish({type: 'committed', value}));

  const save = Effect.gen(function*() {
    if (!draft) return;
    yield* api.project;
    yield* persist(draft);
    yield* refresh();
  });
  const open = (key: string) => Effect.gen(function*() {
    yield* clean;
    yield* api.project;
    yield* select(yield* api.read(key));
  });
  const validate = Effect.gen(function*() {
    if (!draft) return;
    yield* api.project;
    yield* api.validate(saved.key, draft);
  });
  const load = Effect.fn('Scene.load')(function*(key?: string) {
    if (dirty && key === undefined) return yield* warn('请先保存场景。');
    yield* clean;
    yield* api.project;
    const doc = key === undefined ? saved : yield* api.read(key);
    yield* api.load(doc);
    if (key !== undefined) yield* select(doc);
    yield* refresh(true);
  });
  const prepare = Effect.gen(function*() {
    if (!draft) return;
    yield* api.project;
    const doc = dirty ? yield* persist(draft) : saved;
    const {loaded, document} = yield* api.prepare(doc);
    if (loaded) yield* refresh(true);
    return document;
  }).pipe(Effect.withSpan('Scene.prepare'));

  const start = Effect.fn('Scene.start')(function*(restart: boolean, operate: Operate) {
    if (restart) {
      yield* verify;
      const stopped = yield* operate('scene/stop', '停止故障场景');
      if (stopped === false) return;
      const status = yield* runtimeStatus;
      if (status.scene.phase !== 'stopped') return yield* Effect.fail(Error('场景尚未停止，请稍后重试'));
    }
    const doc = yield* prepare;
    if (!doc) return;
    if (!matches(yield* api.project, doc)) return yield* changed();
    yield* operate('scene/start', restart ? '重新启动场景' : '启动场景');
  });
  const runOperation = (path: string, label: string, operate: Operate) =>
    Effect.andThen(verify, operate(path, label));

  const create = Effect.fn('Scene.create')(function*(id: string, sourceKey?: string | null) {
    yield* clean;
    const latest = yield* api.project;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || latest.scenes.some(s => s.key === id))
      return yield* warn('场景标识需唯一，只能包含字母、数字、短横线和下划线。');
    const source = sourceKey ? yield* api.read(sourceKey) : null;
    const document: SceneDraft = source
      ? {...structuredClone(source.document), id} : {id, world: draft?.world ?? null, robots: []};
    yield* select({key: id, revision: '', document});
    return true;
  });
  const importFile = Effect.fn('Scene.import')(function*(file: File) {
    yield* clean;
    const latest = yield* api.project;
    const document = yield* api.importFile(file, latest);
    yield* select({key: document.id, revision: '', document});
    return document.id;
  });
  const discard = Effect.gen(function*() {
    const latest = yield* api.project;
    yield* select(yield* api.read(saved.revision ? saved.key : latest.loaded_scene));
    yield* refresh();
  });

  return {dirty, applied, refresh: refresh(), refreshFrom, verify, open, save, validate, load,
    prepare, start, runOperation, create, importFile, discard};
}

import * as Effect from 'effect/Effect';
import {useEffect, useState} from 'react';
import {workspaceTask, type SceneDocument, type SceneDraft} from '../api';
import type {WorkspaceTransport} from '../core/http';
import {run} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import {sceneCommands} from './scene-commands';
import {useSceneHistory} from "./useSceneHistory";
import { useNotifications } from "../ui/notifications";
import { offlineEditor } from "../simulation/engine";
import {draftKey, type SceneSource} from './scene-source';

export function useSceneDraft(initial: SceneSource, onLoaded?: () => void) {
  const {scoped, workspace:{id:projectId}} = initial;
  const commands = sceneCommands(projectId, scoped);
  const slot = useTaskSlot();
  const [workspace, setWorkspace] = useState(initial.workspace),
    [saved, setSaved] = useState(initial.saved),
    [working, setWorking] = useState(false);
  const {draft,setDraft,replaceDraft,undo,redo,canUndo,canRedo}=useSceneHistory(initial.draft);
  const notify = useNotifications();
  const dirty =
    !!draft &&
    (!saved?.revision ||
      JSON.stringify(draft) !== JSON.stringify(saved.document));
  const checkRuntime = () => run(workspaceTask(Effect.gen(function*() {
    const current = yield* commands.project;
    if (current.loaded_scene !== workspace.loaded_scene || current.loaded_revision !== workspace.loaded_revision) {
      setWorkspace(current);
      onLoaded?.();
      return yield* Effect.fail(Error('运行场景已变更，请核对加载版本后再操作。'));
    }
  })));
  const refresh = Effect.map(commands.project, setWorkspace);
  useEffect(() => {
    if (!draft) return;
    try {
      const key = draftKey(workspace);
      if ((scoped || offlineEditor) && saved.revision)
        window.sessionStorage.setItem(key+'.scene',saved.key);
      if (dirty)
        window.sessionStorage.setItem(key, JSON.stringify({ saved, draft }));
      else window.sessionStorage.removeItem(key);
    } catch {
      /* Browser draft recovery is optional. */
    }
  }, [workspace, saved, draft, dirty, scoped]);
  function submit<A>(action: Effect.Effect<A, Error, WorkspaceTransport>, verify = true) {
    if (slot.busy) return Promise.resolve(undefined);
    setWorking(true);
    const checked = verify ? Effect.andThen(commands.project, action) : action;
    return slot.start(workspaceTask(checked), {
      failure: error => notify(error.message, 'error'),
      settled: () => setWorking(false),
    });
  }
  const retry = () => submit(refresh, false);

  function replace(doc: SceneDocument) {
    setSaved(doc);
    replaceDraft(doc.document);
  }
  function persist(document: SceneDraft) {
    return Effect.tap(commands.save(saved, document), doc => Effect.sync(() => {
      setSaved(doc);
      setDraft(doc.document);
    }));
  }
  function guardDraft() {
    if (dirty) notify('请先保存或放弃当前场景修改。', 'warning');
    return !dirty;
  }
  async function open(key: string) {
    if (guardDraft()) await submit(Effect.map(commands.read(key), replace));
  }
  async function save() {
    if (!draft) return;
    await submit(Effect.gen(function*() {
      yield* persist(draft);
      yield* refresh;
      notify(offlineEditor ? '场景已保存在此浏览器。' : scoped ? '场景已保存。' : '场景已保存，加载后可启动。', 'success');
    }));
  }
  async function validate() {
    if (draft) await submit(Effect.map(commands.validate(saved.key, draft), () => {
      notify('场景校验通过。', 'success');
    }));
  }
  async function loadScene(key?: string) {
    if (dirty) {
      notify(key === undefined ? '请先保存场景。' : '请先保存或放弃当前场景修改。', 'warning');
      return;
    }
    await submit(Effect.gen(function*() {
      const doc = key === undefined ? saved : yield* commands.read(key);
      yield* commands.load(doc);
      if (key !== undefined) replace(doc);
      yield* refresh;
      onLoaded?.();
      notify('已加载保存的场景。', 'success');
    }));
  }
  const load = () => loadScene();
  async function prepareDocument() {
    if (!draft) return;
    return submit(Effect.gen(function*() {
      const doc = dirty ? yield* persist(draft) : saved;
      const {loaded, document} = yield* commands.prepare(doc);
      if (loaded) {
        yield* refresh;
        onLoaded?.();
      }
      return document;
    }));
  }
  async function create(id: string, sourceKey?: string | null) {
    if (slot.busy || !guardDraft()) return false;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || workspace.scenes.some(s => s.key === id)) {
      notify('场景标识需唯一，只能包含字母、数字、短横线和下划线。', 'warning');
      return false;
    }
    return !!await submit(Effect.gen(function*() {
      const source = sourceKey ? yield* commands.read(sourceKey) : null;
      const document: SceneDraft = source
        ? {...structuredClone(source.document), id} : {id, world: draft?.world ?? null, robots: []};
      replace({key: id, revision: '', document});
      return true;
    }));
  }
  async function importScene(file: File) {
    if (!offlineEditor || slot.busy || dirty) return false;
    return !!await submit(Effect.map(commands.importFile(file, workspace), document => {
      replace({key: document.id, revision: '', document});
      notify('已导入 ' + document.id + '，保存后会加入场景列表。', 'success');
      return true;
    }));
  }
  function exportScene(){
    if(!draft)return;
    const blob=new Blob([JSON.stringify({format:'arena.scene.v1',document:draft},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement('a');
    anchor.href=url;
    anchor.download=draft.id+'.arena.json';
    anchor.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function discard() {
    await submit(Effect.gen(function*() {
      const key = saved.revision ? saved.key : workspace.loaded_scene;
      replace(yield* commands.read(key));
      yield* refresh;
      notify('已放弃未保存修改，并读取最新保存版本。');
    }));
  }
  return {
    workspace,
    retry,
    saved,
    draft,
    setDraft,
    undo,redo,canUndo,canRedo,
    dirty,
    working,
    open,
    save,
    validate,
    load,
    prepareDocument,
    prepareRun: async () => !!await prepareDocument(),
    checkRuntime,
    loadScene,
    create,
    importScene,exportScene,
    discard,
    applied:
      !!saved &&
      !!saved.revision &&
      workspace?.loaded_scene === saved.key &&
      workspace.loaded_revision === saved.revision,
  };
}

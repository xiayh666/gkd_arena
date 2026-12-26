import type * as Effect from 'effect/Effect';
import {useEffect, useState} from 'react';
import {workspaceTask} from '../application/workspace';
import type {WorkspaceTransport} from '../core/http';
import {run} from '../core/tasks';
import {offlineEditor} from '../simulation/engine';
import {useCommand} from '../ui/useCommand';
import {useNotifications} from '../ui/notifications';
import {sceneEditor, SceneWarning, type Operate} from './editor';
import {draftKey, type SceneSource} from './scene-source';
import {useSceneHistory} from './useSceneHistory';

export type {Operate} from './editor';

export function useSceneDraft(initial: SceneSource, onLoaded?: () => void) {
  const {scoped} = initial;
  const command = useCommand();
  const [workspace, setWorkspace] = useState(initial.workspace);
  const [saved, setSaved] = useState(initial.saved);
  const {draft, setDraft, replaceDraft, undo, redo, canUndo, canRedo} = useSceneHistory(initial.draft);
  const notify = useNotifications();
  const editor = sceneEditor({scoped, workspace, saved, draft}, change => {
    switch (change.type) {
      case 'selected':
        setSaved(change.value);
        replaceDraft(change.value.document);
        break;
      case 'committed':
        setSaved(change.value);
        setDraft(change.value.document);
        break;
      case 'refreshed':
      case 'loaded':
        setWorkspace(change.value);
        if (change.type === 'loaded') onLoaded?.();
    }
  });
  const {dirty, applied} = editor;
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

  function submit<A>(task: Effect.Effect<A, Error, WorkspaceTransport>, message?: string) {
    return command.submit(workspaceTask(task), {
      success: () => { if (message) notify(message, 'success'); },
      failure: error => notify(error.message, error instanceof SceneWarning ? 'warning' : 'error'),
    });
  }
  const prepareDocument = () => submit(editor.prepare);
  const loadScene = async (key?: string) => { await submit(editor.load(key), '已加载保存的场景。'); };
  async function importScene(file: File) {
    if (!offlineEditor) return false;
    const id = await submit(editor.importFile(file));
    if (id) notify('已导入 ' + id + '，保存后会加入场景列表。', 'success');
    return !!id;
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

  return {
    workspace, saved, draft, setDraft, undo, redo, canUndo, canRedo, dirty, applied, working: command.busy,
    retry: () => submit(editor.refresh),
    open: (key: string) => submit(editor.open(key)),
    save: () => submit(editor.save, offlineEditor ? '场景已保存在此浏览器。' : scoped ? '场景已保存。' : '场景已保存，加载后可启动。'),
    validate: () => submit(editor.validate, '场景校验通过。'),
    load: () => loadScene(), loadScene, prepareDocument,
    startScene: (restart: boolean, operate: Operate) => submit(editor.start(restart, operate)),
    runOperation: async (path: string, label: string, operate: Operate) => {
      await submit(editor.runOperation(path, label, operate));
    },
    prepareRun: async () => !!await prepareDocument(),
    checkRuntime: () => run(workspaceTask(editor.verify)),
    create: async (id: string, sourceKey?: string | null) => !!await submit(editor.create(id, sourceKey)),
    importScene, exportScene,
    discard: () => submit(editor.discard, '已放弃未保存修改，并读取最新保存版本。'),
  };
}

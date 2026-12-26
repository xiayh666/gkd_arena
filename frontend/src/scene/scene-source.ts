import * as Effect from 'effect/Effect';
import {exchange} from '../core/http';
import {workspaceTask, type SceneDocument, type SceneDraft, type Workspace} from '../api';
import {offlineEditor} from '../simulation/engine';
import {afterTask, task, type Resource} from '../core/preparation';

export interface SceneSource {
  scoped: boolean;
  workspace: Workspace;
  saved: SceneDocument;
  draft: SceneDraft;
}

export function draftKey(project: Workspace) {
  const key = 'arena.scene.draft.v1.' + project.id;
  if (!offlineEditor) return key;
  return key + '.offline.' + project.templates.map(t => [t.key,t.model_revision,...t.programs].join(':')).sort().join('/');
}

export function projectPath(id: string, scoped: boolean) {
  return scoped ? 'projects/' + encodeURIComponent(id) : 'project';
}

export function readWorkspace(id: string, scoped: boolean) {
  return Effect.gen(function*() {
    const current = yield* exchange<Workspace>(projectPath(id, scoped));
    if (current.id !== id) return yield* Effect.fail(
      Error('运行环境已经切换到 ' + current.id + '，请返回项目列表刷新。当前草稿保留在本机。'),
    );
    return current;
  });
}

function selectedScene(project: Workspace, scoped: boolean) {
  if (scoped || offlineEditor) {
    try {
      const key = sessionStorage.getItem(draftKey(project) + '.scene');
      if (key && project.scenes.some(scene => scene.key === key)) return key;
    } catch { /* Storage may be disabled. */ }
  }
  return project.loaded_scene;
}

function restore(workspace: Workspace, scoped: boolean, saved: SceneDocument): SceneSource {
  try {
    const cached = JSON.parse(sessionStorage.getItem(draftKey(workspace)) || 'null');
    if (cached?.saved?.key && Array.isArray(cached?.draft?.robots)) {
      const draft = cached.draft;
      if (draft.world === undefined) draft.world = saved.document.world;
      return {workspace, scoped, saved:cached.saved, draft};
    }
  } catch { /* Ignore corrupt browser drafts. */ }
  return {workspace, scoped, saved, draft:saved.document};
}

// Never switch the running service just to inspect a different project.
export function sceneSource(id: string, scoped: boolean): Resource<SceneSource> {
  const workspace = task(workspaceTask(readWorkspace(id, scoped)));
  const document = afterTask([workspace], project => {
    const key = selectedScene(project, scoped);
    return workspaceTask(exchange<SceneDocument>(projectPath(id, scoped) + '/scenes/' + encodeURIComponent(key)));
  });
  return afterTask([workspace, document], (project, saved) => Effect.sync(() => restore(project, scoped, saved)));
}

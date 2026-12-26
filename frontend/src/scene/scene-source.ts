import * as Effect from 'effect/Effect';
import type {SceneDocument, SceneDraft, Workspace} from '../api';
import {afterTask, task, type Resource} from '../core/preparation';
import {attempt} from '../core/tasks';
import {StorageAccess} from '../core/storage';
import type {WorkspaceTransport} from '../core/http';
import {offlineEditor} from '../simulation/engine';
import {isDraftCache} from './contracts';
import {sceneCommands} from './scene-commands';

export interface SceneSource {
  scoped: boolean;
  workspace: Workspace;
  saved: SceneDocument;
  draft: SceneDraft;
  cacheKey?: string;
}
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function draftKey(project: Workspace, prefix = '') {
  const key = prefix + 'arena.scene.draft.v1.' + project.id;
  if (!offlineEditor) return key;
  return key + '.offline.' + project.templates.map(t => [t.key,t.model_revision,...t.programs].join(':')).sort().join('/');
}

// A draft records its own base. The latest read may be a different scene
// (the server is shared) and cannot silently provide a new write revision.
export function sceneRecovery(cacheKey: string, scoped: boolean, store: () => Store = () => sessionStorage) {
  const selected = (project: Workspace) => attempt(() => {
    if (scoped || offlineEditor) {
      const key = store().getItem(cacheKey + '.scene');
      if (key && project.scenes.some(scene => scene.key === key)) return key;
    }
    return project.loaded_scene;
  }).pipe(Effect.catch(() => Effect.succeed(project.loaded_scene)));

  const restore = (workspace: Workspace, saved: SceneDocument) => Effect.gen(function*() {
    const cached = yield* attempt((): unknown => JSON.parse(store().getItem(cacheKey) || 'null'))
      .pipe(Effect.catch(() => Effect.succeed(null)));
    const context = {workspace, scoped, cacheKey};
    if (!isDraftCache(cached)) return {...context, saved, draft:saved.document};
    const {draft} = cached;
    const world = cached.saved.key === saved.key ? saved.document.world : cached.saved.document.world;
    return {...context, saved:cached.saved, draft:draft.world === undefined ? {...draft, world} : draft};
  });

  const remember = (saved: SceneDocument, draft: SceneDraft, dirty: boolean) => attempt(() => {
    const storage = store();
    if (dirty) storage.setItem(cacheKey, JSON.stringify({saved, draft}));
    else storage.removeItem(cacheKey);
    if ((scoped || offlineEditor) && saved.revision) storage.setItem(cacheKey + '.scene', saved.key);
  });
  return {selected, restore, remember};
}

// Never switch the running service just to inspect a different project.
export function sceneSource(id: string, scoped: boolean, prefix = ''): Resource<SceneSource, WorkspaceTransport | StorageAccess> {
  const commands = sceneCommands(id, scoped);
  const workspace = task(commands.project);
  const recovery = afterTask([workspace], project => Effect.map(StorageAccess, storage =>
    sceneRecovery(draftKey(project, prefix), scoped, storage.tab)));
  const document = afterTask([workspace, recovery], (project, cache) =>
    Effect.flatMap(cache.selected(project), key => commands.read(key)));
  return afterTask([workspace, document, recovery], (project, saved, cache) => cache.restore(project, saved));
}

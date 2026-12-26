import * as Effect from 'effect/Effect';
import type {SceneDocument, SceneDraft, Workspace} from '../api';
import {exchange} from '../core/http';
import {attempt, fromPromise} from '../core/tasks';
import {projectPath, readWorkspace} from './scene-source';

export function sceneCommands(id: string, scoped: boolean) {
  const root = projectPath(id, scoped) + '/scenes/';
  const path = (key: string) => root + encodeURIComponent(key);
  const project = readWorkspace(id, scoped);
  const read = (key: string) => exchange<SceneDocument>(path(key));
  const save = (saved: SceneDocument, draft: SceneDraft) =>
    exchange<SceneDocument>(path(saved.key), 'PUT', {body: {revision: saved.revision || null, document: draft}});
  const validate = (key: string, draft: SceneDraft) =>
    exchange<void>(path(key) + '/validate', 'POST', {body: draft});
  const load = (doc: SceneDocument) =>
    exchange<void>(path(doc.key) + '/load', 'POST', {body: {revision: doc.revision}});

  function prepare(doc: SceneDocument) {
    return Effect.gen(function*() {
      if (scoped) {
        const latest = yield* read(doc.key);
        if (latest.revision !== doc.revision)
          return yield* Effect.fail(Error('场景已更新，请刷新后再启动仿真。'));
        return {document: latest, loaded: false};
      }
      // A backend restart may have selected a different revision.
      const current = yield* project;
      const loaded = current.loaded_scene !== doc.key || current.loaded_revision !== doc.revision;
      if (loaded) yield* load(doc);
      return {document: doc, loaded};
    });
  }

  function importFile(file: File, workspace: Workspace) {
    return Effect.gen(function*() {
      if (file.size > 2 * 1024 * 1024) return yield* Effect.fail(Error('场景文件需小于 2 MB。'));
      const scene = yield* fromPromise(() => file.text()).pipe(
        Effect.flatMap(text => attempt(() => JSON.parse(text))),
        Effect.mapError(() => Error('无法读取场景 JSON 文件。')),
      );
      if (scene?.format !== 'arena.scene.v1' || !scene.document)
        return yield* Effect.fail(Error('请选择从 Arena 导出的场景文件。'));
      // Validate against the installed edition before exposing a draft to the renderer.
      const input: SceneDraft = scene.document;
      yield* exchange(root + 'import/validate', 'POST', {body: input});
      const known = new Set(workspace.scenes.flatMap(s => [s.key, s.id]));
      let key = input.id;
      for (let n = 2; known.has(key); n++) {
        const suffix = '-' + n;
        key = input.id.slice(0, 64 - suffix.length) + suffix;
      }
      return {...input, id: key};
    });
  }
  return {project, read, save, validate, load, prepare, importFile};
}

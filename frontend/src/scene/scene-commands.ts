import * as Effect from 'effect/Effect';
import type {SceneDocument, SceneDraft, Workspace} from '../api';
import {exchange} from '../core/http';
import {attempt, fromPromise} from '../core/tasks';
import {projectResponse} from '../application/contracts';
import {importDocument, sceneResponse} from './contracts';

export function projectPath(id: string, scoped: boolean) {
  return scoped ? 'projects/' + encodeURIComponent(id) : 'project';
}

export function readWorkspace(id: string, scoped: boolean) {
  return Effect.gen(function*() {
    const current = yield* Effect.flatMap(exchange(projectPath(id, scoped)), projectResponse);
    if (current.id !== id) return yield* Effect.fail(
      Error('运行环境已经切换到 ' + current.id + '，请返回项目列表刷新。当前草稿保留在本机。'),
    );
    return current;
  });
}

export function sceneCommands(id: string, scoped: boolean) {
  const root = projectPath(id, scoped) + '/scenes/';
  const path = (key: string) => root + encodeURIComponent(key);
  const project = readWorkspace(id, scoped);
  const forKey = (key: string) => (value: unknown) => sceneResponse(value).pipe(
    Effect.filterOrFail(doc => doc.key === key && !!doc.revision, () => Error('场景标识或修订号不一致，请刷新。')),
  );
  const read = (key: string) => Effect.flatMap(exchange(path(key)), forKey(key));
  const save = (saved: SceneDocument, draft: SceneDraft) =>
    Effect.flatMap(exchange(path(saved.key), 'PUT', {body: {
      revision: saved.revision || null, document: draft,
    }}), forKey(saved.key));
  const validate = (key: string, draft: SceneDraft) =>
    exchange(path(key) + '/validate', 'POST', {body: draft});
  const load = (doc: SceneDocument) =>
    exchange(path(doc.key) + '/load', 'POST', {body: {revision: doc.revision}});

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
      // Check the file shape locally, then validate the installed edition.
      const {document: input} = yield* importDocument(scene);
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

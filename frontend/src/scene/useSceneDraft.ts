import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import {useMemo} from 'react';
import {useService} from '../ui/useService';
import type {SceneEdit, EditResult} from './edits';
import type {DraftChange} from './history';
import type {SceneSource} from './scene-source';
import {initialScene, sceneLayer, SceneSession} from './session';

const changes = Effect.map(SceneSession, service => service.changes);

export function useSceneDraft(initial: SceneSource) {
  const layer = useMemo(() => sceneLayer(initial), [initial]);
  const seed = useMemo(() => initialScene(initial), [initial]);
  const {state, dispatch, execute} = useService(layer, changes, seed);
  const send = <A,>(action: (session: SceneSession['Service']) => Effect.Effect<A>) =>
    execute(Effect.flatMap(SceneSession, action))?.then(exit => exit._tag === 'Success' ? exit.value : undefined)
      ?? Promise.resolve(undefined);
  const {history, generation, ...view} = state;
  const prepareDocument = () => send(session => session.prepare);
  const loadScene = async (key?: string) => { await send(session => session.load(key)); };
  return {
    ...view, canUndo:!!history.past.length, canRedo:!!history.future.length,
    applyEdit:(action:SceneEdit, accepted?:(result:EditResult) => void) => dispatch(Effect.flatMap(
      SceneSession, session => Effect.map(session.applyEdit(generation, action), result => { if (result) accepted?.(result); }),
    )),
    setDraft:(value: DraftChange) => dispatch(Effect.flatMap(SceneSession, session => session.setDraft(value))),
    undo:() => dispatch(Effect.flatMap(SceneSession, session => session.undo)),
    redo:() => dispatch(Effect.flatMap(SceneSession, session => session.redo)),
    retry:() => send(session => session.retry),
    open:(key: string) => send(session => session.open(key)),
    save:() => send(session => session.save),
    validate:() => send(session => session.validate),
    load:() => loadScene(), loadScene, prepareDocument,
    startScene:(restart: boolean) => send(session => session.start(restart)),
    runOperation:async (path: string, label: string) => {
      await send(session => session.run(path, label));
    },
    prepareRun:async () => !!await prepareDocument(),
    async checkRuntime() {
      const exit = await execute(Effect.flatMap(SceneSession, session => session.verify));
      if (!exit) throw Error('场景已关闭');
      if (exit._tag === 'Failure') throw Cause.squash(exit.cause);
    },
    create:async (id: string, from?: string | null) => !!await send(session => session.create(id, from)),
    importScene:async (file: File) => !!await send(session => session.importFile(file)),
    exportScene:() => dispatch(Effect.flatMap(SceneSession, session => session.exportFile)),
    discard:() => send(session => session.discard),
  };
}

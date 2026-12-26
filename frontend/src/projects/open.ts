import * as Effect from 'effect/Effect';
import {afterTask, type Resource} from '../core/preparation';
import {catalogVersion} from '../downloads/library';
import {sceneSource} from '../scene/scene-source';
import {offlineEditor} from '../simulation/engine';

type ProjectRequest = {
  id: string;
  activeProjectId: string;
  browserSimulation?: boolean;
  prefix: string;
};

// The view supplies its editor and its readiness signal. A CLI can supply
// another consumer and a different check without changing the scene workflow.
export function openProject<A, R, Ready>(
  request: ProjectRequest, editor: Resource<A, R>, ready: Resource<unknown, Ready>,
) {
  const {id, activeProjectId, browserSimulation, prefix} = request;
  const browser = !!browserSimulation || id !== activeProjectId;
  const scene = sceneSource(id, browser && !offlineEditor, prefix);
  const content = afterTask([catalogVersion, editor, scene], (_, Editor, initial) =>
    Effect.succeed({Editor, initial, browser}));
  return {content, ready};
}

import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import {WorkspaceTransport} from '../core/http';
import {workspaceResponse} from '../downloads/workspace';

// The browser entry point chooses the transport once. Repositories only
// declare WorkspaceTransport and can be run against an entirely different host.
export const workspaceContext = Context.make(WorkspaceTransport, {send: workspaceResponse});

export function workspaceTask<A, E, R>(task: Effect.Effect<A, E, R>) {
  return Effect.provideContext(task, workspaceContext);
}

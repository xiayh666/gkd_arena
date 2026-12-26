import * as Effect from 'effect/Effect';
import {useMemo} from 'react';
import {useService} from '../ui/useService';
import type {Arch} from './agentUpdate';
import {AgentUpdates, idleUpdates} from './agentUpdates';
import {browserAgent} from './browserAgent';
import type {Nuc} from './registry';

const changes = Effect.map(AgentUpdates, owner => owner.changes);
const check = Effect.flatMap(AgentUpdates, owner => owner.check());
const install = Effect.flatMap(AgentUpdates, owner => owner.install());
const cancel = Effect.flatMap(AgentUpdates, owner => owner.cancel());
const clear = Effect.flatMap(AgentUpdates, owner => owner.clearDownload);

export function useAgentUpdates(scope?: string, device?: Nuc) {
  const layer = useMemo(() => browserAgent(scope && device ? {scope, device} : undefined),
    [scope, device?.id, device?.host, device?.port, device?.user, device?.revision]);
  const {state, dispatch} = useService(layer, changes, idleUpdates);
  return {
    ...state,
    check:() => dispatch(check), install:() => dispatch(install), cancel:() => dispatch(cancel),
    choose:(file?: File) => dispatch(Effect.flatMap(AgentUpdates, owner => owner.choose(file))),
    download:(arch: Arch) => dispatch(Effect.flatMap(AgentUpdates, owner => owner.download(arch))),
    clear:() => dispatch(clear),
  };
}

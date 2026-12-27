import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {useMemo} from 'react';
import {useAccount} from '../accounts/account';
import {ResourceLink} from '../downloads/connection';
import {hosted} from '../downloads/peer';
import {useService} from '../ui/useService';
import {browserConnection} from './browserAgent';
import {ProgramHost, VehiclePrograms, idlePrograms, programsLayer} from './programs';
import type {ProgramChange} from './programTransfer';
import type {Nuc} from './registry';

const changes = Effect.map(VehiclePrograms,service => service.changes);
const check = Effect.flatMap(VehiclePrograms,service => service.check());
const catalog = Effect.flatMap(VehiclePrograms,service => service.catalog());
const cancel = Effect.flatMap(VehiclePrograms,service => service.cancel);
export function useProgramManager(scope:string,device:Nuc) {
  const owner = !!useAccount()?.user.owner && hosted;
  const layer = useMemo(() => Layer.provide(programsLayer,Layer.effect(ProgramHost,
    Effect.map(ResourceLink, resources => ({events:window,open:browserConnection(scope,device),
      resources:owner ? resources : undefined})))),[scope,device.id,device.revision,device.user,device.host,device.port,owner]);
  const {ready,state,dispatch} = useService(layer,changes,idlePrograms);
  return {
    ...state, ready, owner, check:() => dispatch(check), catalog:() => dispatch(catalog), cancel:() => dispatch(cancel),
    choose:(files:readonly File[]) => dispatch(Effect.flatMap(VehiclePrograms,service => service.choose(files))),
    apply:(change:ProgramChange) => dispatch(Effect.flatMap(VehiclePrograms,service => service.apply(change))),
  };
}

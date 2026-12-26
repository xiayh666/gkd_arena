import * as Effect from 'effect/Effect';
import {useMemo} from 'react';
import {useAccount} from '../accounts/account';
import {useService} from '../ui/useService';
import {browserDirectory} from './browserDirectory';
import {DeviceDirectory, emptyDirectory, type DeviceIssue} from './directory';
import {accountScope, type Nuc} from './registry';

const changes = Effect.map(DeviceDirectory, owner => owner.changes);

export function useDevices(enabled = true, robots: readonly string[] = []) {
  const scope = accountScope(useAccount()?.user.id);
  const keys = JSON.stringify(robots);
  const layer = useMemo(() => enabled ? browserDirectory(scope, robots) : null, [scope, enabled, keys]);
  const {state, dispatch, execute, access} = useService(layer, changes, emptyDirectory);
  async function submit<A>(command: Effect.Effect<A, DeviceIssue, DeviceDirectory>) {
    const result = await execute(Effect.result(command));
    if (result?._tag === 'Success' && access(Effect.succeed(true))) return result.value;
  }
  return {
    scope, devices:state.devices, bindings:state.bindings, loading:enabled && state.loading,
    error:state.error?.message, bindingError:state.bindingError?.message, writing:state.writing,
    bind:(robot:string, id:string) => dispatch(Effect.flatMap(DeviceDirectory, owner => owner.bind(robot, id))),
    save:(entry:Nuc, input:string, previous?:Nuc) =>
      submit(Effect.flatMap(DeviceDirectory, owner => owner.save(entry, input, previous))),
    remove:(device:Nuc) => submit(Effect.flatMap(DeviceDirectory, owner => owner.remove(device))),
  };
}
export type Devices = ReturnType<typeof useDevices>;

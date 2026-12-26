import type {Definition} from '../api';
import {robotKey} from '../robots/robot-definition';
import type {RobotEntity} from '../scene/scene-objects';
import type {DirectorySnapshot} from './directory';

type Input = {
  id:string; name:string; robot:Definition; instance?:string; generation?:string; buses:string[];
};
type Directory = Pick<DirectorySnapshot, 'devices' | 'bindings'> & {scope:string};

// Explicit selections never fall back to a different NUC or generation.
// The UI can retain an unavailable choice while the directory refreshes.
export function debugSources(project:string, definitions:Definition[], registry:Directory, instances:RobotEntity[],
                             selected?:string, pick?:string, highlighted?:string) {
  const devices = new Map(registry.devices.map(device => [device.id, device]));
  const configured = definitions.flatMap(robot => {
    const id = robotKey(robot), mount = registry.bindings.get(id);
    const device = mount && devices.get(mount);
    return device ? [{id, robot, device}] : [];
  });
  const ssh = selected ? configured.find(item => item.id === selected)
    : configured.find(item => item.robot.definition_id === project) ?? configured[0];
  const device = ssh?.device;
  const sshScope = JSON.stringify([project, registry.scope, ssh?.id, device?.id, device?.revision]);
  const inputs: Input[] = [];
  for (const instance of instances) {
    const robot = instance.definition;
    if (!robot) continue;
    const isolation = instance.runtime?.environment_running ? instance.runtime.isolation : undefined;
    inputs.push({id:'sim:' + instance.id, name:'仿真 · ' + instance.label, robot, instance:instance.id,
      generation:isolation?.generation, buses:isolation?.can_buses ?? robot.can_buses});
  }
  for (const {id, robot, device} of configured)
    inputs.push({id:'nuc:' + id, name:'NUC · ' + robot.definition_id + ' / ' + device.name, robot, buses:[]});
  for (const robot of definitions)
    inputs.push({id:'file:' + robotKey(robot), name:'记录 · ' + robot.definition_id + ' ' + (robot.version ?? ''), robot, buses:[]});
  const source = pick ? inputs.find(item => item.id === pick)
    : inputs.find(item => item.instance && item.instance === highlighted) ?? inputs[0];
  const simulation = !!source?.instance;
  const fromNUC = source?.id.startsWith('nuc:') ?? false;
  const sourceMatches = !!ssh && source?.id === 'nuc:' + ssh.id;
  const robot = source?.robot;
  const scope = JSON.stringify([project, registry.scope, source?.id, source?.generation, robot && robotKey(robot),
    fromNUC ? sshScope : null, source?.buses]);
  return {configured, ssh, sshScope, device, inputs, source, simulation, fromNUC, sourceMatches, robot, scope};
}

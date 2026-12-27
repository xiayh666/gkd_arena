import type {Definition, Workspace} from '../api';
import {driveFromConfig, isDriveOverride} from '../devices/damiao';
import {feedbackDefaults} from '../vehicle/feedback';

type Template = Workspace['templates'][number];
type Motor = Definition['motors'][number];

// Feedback ranges are f32 on the device. A database JSON projection can
// retain more decimal digits than the equivalent directly serialized f32.
function sameRange(left?: number, right?: number) {
  return left === right || (left !== undefined && right !== undefined && Math.fround(left) === Math.fround(right));
}

function sameHardware(motors: Motor[], base: Motor[]) {
  const remaining = new Map(base.map(m => [m.name, m]));
  if (remaining.size !== base.length || motors.length !== base.length) return false;
  for (const m of motors) {
    const original = remaining.get(m.name);
    if (!original || original.model !== m.model || original.bus !== m.bus ||
      original.id !== m.id || original.joint !== m.joint ||
      original.feedback?.master_id !== m.feedback?.master_id ||
      !sameRange(original.feedback?.position_range_rad, m.feedback?.position_range_rad) ||
      !sameRange(original.feedback?.velocity_range_rad_s, m.feedback?.velocity_range_rad_s) ||
      !!original.drive !== !!m.drive) return false;
    remaining.delete(m.name);
  }
  return true;
}

// The registered default can have its own hardware revision. Compare the
// selected snapshot to that default and the independently loaded catalog,
// keeping all three identities separate from the published geometry.
export function sharedGeometrySource(template: Template, templates: Template[], definitions: Definition[],
  pinned: string | null | undefined, published: string | undefined) {
  const {visual, motors, variant_id} = template;
  const isDefault = variant_id === 'default';
  if (!visual || !pinned || pinned !== template.model_revision || pinned !== visual.model_revision ||
      !variant_id || !published || published === pinned ||
      visual.geometry_revision !== published || !visual.url || !visual.source_sha256 || !motors) return;
  if ((!isDefault || template.definition_id === 'heavy') && !motors.some(m => m.drive)) return;
  for (const base of templates) {
    if (base.definition_id !== template.definition_id || base.version !== template.version ||
        base.variant_id !== 'default' || !base.model_revision || !base.visual ||
        base.visual.model_revision !== base.model_revision || (base.visual.geometry_revision ?? base.model_revision) !== published ||
        base.visual.url !== visual.url || base.visual.source_sha256 !== visual.source_sha256 ||
        (base.model_revision === pinned) !== isDefault ||
        !base.motors || !sameHardware(motors, base.motors)) continue;
    const source = definitions.find(d => d.definition_id === base.definition_id && d.version === base.version &&
      d.visual?.model_revision === base.model_revision && d.visual?.geometry_revision === base.visual?.geometry_revision &&
      d.visual?.url === visual.url && d.visual.source_sha256 === visual.source_sha256 &&
      sameHardware(motors, d.motors));
    if (source) return source;
  }
}

// Only the public drive and feedback fields cross the Worker boundary.
// Allocate new records for every instance, even for a shared template.
export function simulationMotors(template: Template, source: Definition, geometry: string) {
  const originals = new Map(source.motors.map(m => [m.name, m]));
  // One early registration used sequential feedback IDs. Its copies share
  // the published geometry, but inherit this wiring from the hardware snapshot.
  const sequential = geometry === '21bba6a2452a45a8' ||
    (template.visual?.geometry_revision !== undefined && source.visual?.model_revision === '21bba6a2452a45a8');
  const armAddresses = new Set<number>();
  let requiresDrives = template.variant_id !== 'default' && template.visual?.geometry_revision !== undefined;
  const motors = (template.motors ?? source.motors).map((m): Motor => {
    const {name, bus, id, joint, model} = m;
    const motor: Motor = {name, bus, id, joint, model};
    const defaults = source.definition_id === 'heavy' ? feedbackDefaults(source, m) : undefined;
    if (m.feedback || defaults) {
      const master_id = m.feedback?.master_id ?? (defaults && sequential ? 16 + id : defaults?.master_id);
      if (source.definition_id === 'heavy' && joint.startsWith('arm_') && master_id !== undefined) {
        // The published Heavy controller routes feedback by CAN identifier.
        // 0x7ff is reserved for drive register requests.
        if (!Number.isInteger(master_id) || master_id < 1 || master_id >= 0x7ff || armAddresses.has(master_id))
          throw Error(name + ' 的机械臂 CAN 反馈地址重复或无效。');
        armAddresses.add(master_id);
      }
      const position_range_rad = m.feedback?.position_range_rad ?? defaults?.position_range_rad;
      const velocity_range_rad_s = m.feedback?.velocity_range_rad_s ?? defaults?.velocity_range_rad_s;
      motor.feedback = {master_id, position_range_rad, velocity_range_rad_s};
    }
    if (m.drive !== undefined) {
      if (!isDriveOverride(m.drive)) throw Error(name + ' 的达妙驱动配置无效。');
      motor.drive = driveFromConfig(m.drive);
      const mode = m.drive.control_mode;
      if (motor.drive?.servo || mode === 'position_velocity' || mode === 'position_force' ||
          originals.get(name)?.drive?.control_mode !== mode) requiresDrives = true;
    }
    return motor;
  });
  return {motors, requiresDrives};
}

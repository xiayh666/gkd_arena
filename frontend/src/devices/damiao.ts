import type {DeviceModel, MotorConfiguration, MotorDrive} from '../api';
import mechanics from '../../../crates/arena-devices/src/damiao-mechanics.json';

export type DamiaoMode = MotorDrive['control_mode'];
export const damiaoModes = ['mit', 'position_velocity', 'velocity', 'position_force'] as const;
export const damiaoModeLabels: Record<DamiaoMode, string> = {
  mit:'MIT', position_velocity:'位置速度', velocity:'速度', position_force:'力位混控',
};

// The legacy J6006 uses the same codec without Damiao's speed frame offset.
export function isDamiao(model?: DeviceModel) {
  return model?.protocol === 'float_velocity' && model.parameters?.command_base === 0x200;
}

// The profile and the physics engine share these limits. A CAN feedback
// range only determines how torque is encoded on the wire.
export function shaftLimit(model: DeviceModel) {
  const product = mechanics.products.find(p => model.product_key
    ? p.product_key === model.product_key : p.model === model.name);
  const fallback = product?.shaft_peak_nm ?? mechanics.fallback_nm;
  return {peak:model.torque_nm_at_limit ?? fallback, fallback, estimated:!product};
}

export function damiaoRanges(model: DeviceModel, options: unknown) {
  const config = record(options) ? options : {};
  function range(key: string, unit: string) {
    const raw = config[key] ?? model.parameters[key];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? '±' + Number(raw.toPrecision(6)) + ' ' + unit : '未知';
  }
  return {
    位置量程:range('position_range_rad', 'rad'),
    速度量程:range('velocity_range_rad_s', 'rad/s'),
    力矩量程:range('torque_range_nm', 'N·m'),
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function damiaoMode(drive: unknown): DamiaoMode | undefined {
  if (record(drive)) return damiaoModes.find(mode => mode === drive.control_mode);
}

// Old assemblies encode the initial mode as a single protocol flag. Keep
// their records intact until a drive setting is actually changed.
export function motorDriveFor(motor: MotorConfiguration): MotorDrive | undefined {
  if (motor.drive !== undefined) return driveFromConfig(motor.drive);
  const options = motor.protocol_config;
  if (options == null) return {control_mode:'velocity'};
  if (!record(options) || (options.mit !== undefined && typeof options.mit !== 'boolean')) return;
  return {control_mode:options.mit ? 'mit' : 'velocity'};
}

type Servo = NonNullable<MotorDrive['servo']>;
type Parameter = keyof Servo;
export const servoFields = {
  position_kp:{label:'位置环 Kp', unit:'s⁻¹', max:10000, zero:false},
  position_ki:{label:'位置环 Ki', unit:'s⁻²', max:10000, zero:true},
  velocity_kp:{label:'速度环 Kp', unit:'N·m/(rad/s)', max:10000, zero:false},
  velocity_ki:{label:'速度环 Ki', unit:'N·m/rad', max:10000, zero:true},
  acceleration_rad_s2:{label:'加速度', unit:'rad/s²', max:100000, zero:false},
  deceleration_rad_s2:{label:'减速度', unit:'rad/s²', max:100000, zero:false},
} satisfies Record<Parameter, {label:string; unit:string; max:number; zero:boolean}>;
const parameters = Object.keys(servoFields) as Parameter[];

export function servoParameters(mode: DamiaoMode) {
  if (mode === 'mit') return [];
  return parameters.filter(key => mode !== 'velocity' || !key.startsWith('position_'));
}

export function servoIssue(key: Parameter, value: unknown) {
  const field = servoFields[key];
  if (value === undefined || (typeof value === 'number' && Number.isFinite(value)
    && value <= field.max && (field.zero ? value >= 0 : value > 0))) return;
  return (field.zero ? '请填写 0 至 ' : '请填写大于 0 且不超过 ') + field.max + ' 的数值';
}

// Both built-in axes and added components use the same drive contract.
export function isDriveOverride(config: unknown): config is MotorDrive {
  if (!record(config) || !damiaoMode(config) ||
      Object.keys(config).some(key => key !== 'control_mode' && key !== 'servo')) return false;
  if (config.servo === undefined) return true;
  const servo = config.servo;
  return record(servo) && Object.keys(servo).every(key => Object.hasOwn(servoFields, key))
    && parameters.every(key => !servoIssue(key, servo[key]));
}

export function driveFromConfig(config: unknown): MotorDrive | undefined {
  const control_mode = damiaoMode(config);
  if (!control_mode) return;
  const servo: Servo = {};
  if (record(config) && record(config.servo)) {
    for (const key of parameters) {
      const value = config.servo[key];
      if (typeof value === 'number') servo[key] = value;
    }
  }
  return Object.keys(servo).length ? {control_mode, servo} : {control_mode};
}

export function changeDrive(drive: MotorDrive | undefined, control_mode: DamiaoMode, change?: {key:Parameter; text:string}): MotorDrive {
  const servo: Servo = {};
  for (const key of servoParameters(control_mode)) {
    const value = key === change?.key ? (change.text === '' ? undefined : Number(change.text)) : drive?.servo?.[key];
    if (value !== undefined) servo[key] = value;
  }
  return Object.keys(servo).length ? {control_mode, servo} : {control_mode};
}

export function motorWithDrive(motor: MotorConfiguration, drive: MotorDrive): MotorConfiguration {
  if (!record(motor.protocol_config)) return {...motor, drive};
  const {mit, servo, control_mode, drive:legacyDrive, ...protocol_config} = motor.protocol_config;
  return {...motor, drive, protocol_config:Object.keys(protocol_config).length ? protocol_config : null};
}

export function switchMotorModel(motor: MotorConfiguration, name: string, models: DeviceModel[]): MotorConfiguration {
  const old = models.find(model => model.name === motor.model);
  const next = models.find(model => model.name === name);
  if (old?.protocol === next?.protocol && isDamiao(old) === isDamiao(next)) return {...motor, model:name};
  const {drive, ...base} = motor;
  return {...base, model:name, protocol_config:null, ...(isDamiao(next) ? {drive:{control_mode:'velocity'}} : {})};
}

import type {DeviceModel, MotorDrive} from '../api';

export type DamiaoMode = MotorDrive['control_mode'];
export const damiaoModes = ['mit', 'position_velocity', 'velocity', 'position_force'] as const;
export const damiaoModeLabels: Record<DamiaoMode, string> = {
  mit:'MIT', position_velocity:'位置速度', velocity:'速度', position_force:'力位混控',
};

// The legacy J6006 uses the same codec without Damiao's speed frame offset.
export function isDamiao(model?: DeviceModel) {
  return model?.protocol === 'float_velocity' && model.parameters?.command_base === 0x200;
}

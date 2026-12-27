import {expect, test} from 'vitest';
import type {DeviceModel, MotorConfiguration, MotorDrive} from '@/api';
import {changeDrive, driveFromConfig, isDamiao, isDriveOverride, motorDriveFor, motorWithDrive,
  servoParameters, shaftLimit, switchMotorModel} from '@/devices/damiao';
import {invalidMotorProtocol} from '@/devices/motor-joints';
import {blankModel, editParameters, patchModel} from '@/devices/editing';
import {modelErrors, type ProtocolSchema} from '@/devices/device-models';
import models from '../../../../crates/arena-devices/src/models.json';
import schemas from '../../../../crates/arena-devices/src/profile_schema.json';

const model: DeviceModel = models.find(m => m.name === 'DM_J4310')!;
const motor: MotorConfiguration = {
  name:'left', model:model.name, bus:'can0', id:1, joint:'elbow', ratio:1, direction:-1, encoder_offset_rad:-.1,
  protocol_config:{master_id:17, dm_queries:true, mit:true, velocity_range_rad_s:45, position_range_rad:12.5},
};

test('the protocol and speed frame offset identify a Damiao drive independently of the model name', () => {
  expect(isDamiao({...model, name:'Custom'})).toBe(true);
  expect(isDamiao({...model, protocol:'dji_grouped'})).toBe(false);
  expect(isDamiao({...model, parameters:{command_base:0}})).toBe(false);
  expect(isDamiao(models.find(m => m.name === 'J6006'))).toBe(false);
  expect(switchMotorModel(motor, 'DM_J4340', models).protocol_config).toEqual(motor.protocol_config);
  const tuned = motorWithDrive(motor, {control_mode:'position_force', servo:{position_kp:3}});
  expect(switchMotorModel(tuned, 'DM_J4340', models).drive).toEqual(tuned.drive);
  const legacy = switchMotorModel(tuned, 'J6006', models);
  expect(legacy.protocol_config).toBeNull();
  expect(legacy).not.toHaveProperty('drive');
  expect(switchMotorModel(legacy, model.name, models)).toMatchObject({protocol_config:null, drive:{control_mode:'velocity'}});
});

test('simulation uses shaft limits independent of CAN scaling and retains explicit custom limits', () => {
  for (const [modelName, key, peak] of [
    ['DM_J4310','dm-j4310',7], ['DM_J4340','dm-j4340',27], ['DM_J8009P','dm-j8009p',40],
  ] as const) {
    const dm=models.find(m=>m.name===modelName)!;
    expect(shaftLimit(dm).peak).toBe(peak);
    expect(shaftLimit({...dm,name:'custom',product_key:key,parameters:{torque_range_nm:2}}))
      .toEqual({peak,fallback:peak,estimated:false});
    expect(shaftLimit({...dm,torque_nm_at_limit:1.5}).peak).toBe(1.5);
  }
  expect(shaftLimit({...model,name:'custom'})).toEqual({peak:1,fallback:1,estimated:true});
});

test('legacy modes read without rewriting. New instance settings retain addressing and feedback ranges', () => {
  expect(motorDriveFor({...motor, protocol_config:undefined})).toEqual({control_mode:'velocity'});
  expect(motorDriveFor({...motor, protocol_config:{mit:false}})).toEqual({control_mode:'velocity'});
  expect(motorDriveFor({...motor, drive:{control_mode:'position_force'}})).toEqual({control_mode:'position_force'});
  expect(driveFromConfig({control_mode:'unknown'})).toBeUndefined();
  const initial = motorDriveFor(motor);
  expect(initial).toEqual({control_mode:'mit'});
  const drive = changeDrive(initial, 'position_velocity', {key:'position_ki', text:'0'});
  const changed = motorWithDrive(motor, drive);
  expect(changed.drive).toEqual({control_mode:'position_velocity', servo:{position_ki:0}});
  expect(changed.protocol_config).toEqual({
    master_id:17, dm_queries:true, velocity_range_rad_s:45, position_range_rad:12.5,
  });
  expect(motorDriveFor(changed)).toEqual(drive);
  expect(invalidMotorProtocol(changed, models)).toBe(false);
  for (const protocol_config of [{servo:{}}, {control_mode:'velocity'}, {drive}]) {
    expect(invalidMotorProtocol({...motor, protocol_config}, models)).toBe(true);
    expect(motorWithDrive({...motor, protocol_config}, drive).protocol_config).toBeNull();
  }
  expect(motor.protocol_config).toHaveProperty('mit', true);
  expect(isDriveOverride(motor.protocol_config)).toBe(false);
  expect(isDriveOverride({...drive, master_id:18})).toBe(false);
  expect(isDriveOverride(drive)).toBe(true);
});

test('servo tuning stays local to the active loops and clearing the last value restores simulation defaults', () => {
  const initial = changeDrive(undefined, 'position_force', {key:'position_kp', text:'2.5'});
  const tuned = changeDrive(initial, 'position_force', {key:'velocity_ki', text:'0'});
  expect(tuned.servo).toEqual({position_kp:2.5, velocity_ki:0});
  const velocity = changeDrive(tuned, 'velocity');
  expect(velocity).toEqual({control_mode:'velocity', servo:{velocity_ki:0}});
  expect(changeDrive(velocity, 'velocity', {key:'velocity_ki', text:''})).toEqual({control_mode:'velocity'});
  expect(changeDrive(tuned, 'mit')).toEqual({control_mode:'mit'});
  expect(servoParameters('mit')).toEqual([]);
});

test.each([
  ['velocity_kp', 10000, false], ['position_kp', 10000, false],
  ['velocity_ki', 10000, true], ['position_ki', 10000, true],
  ['acceleration_rad_s2', 100000, false], ['deceleration_rad_s2', 100000, false],
] as const)('%s uses finite, bounded physical units in the editor and in the saved drive', (key, max, zero) => {
  const config = (value:unknown) => ({control_mode:'position_velocity', servo:{[key]:value}});
  for (const value of [-1, max + 1, NaN, Infinity, '1', null]) {
    expect(isDriveOverride(config(value))).toBe(false);
    expect(invalidMotorProtocol({...motor, drive:config(value) as MotorDrive}, models)).toBe(true);
  }
  expect(isDriveOverride(config(0))).toBe(zero);
  expect(isDriveOverride(config(max))).toBe(true);
  expect(isDriveOverride(config(.01))).toBe(true);
});

test('instance-only settings never pass as a model parameter. A blank output-shaft model needs no reduction input', () => {
  const schema = {...schemas.find(s => s.id === 'float_velocity')!, example:model} as ProtocolSchema;
  const blank = patchModel(blankModel(), {protocol:'float_velocity', command_mode:'velocity'}).draft;
  expect(editParameters(blank, JSON.stringify(model.parameters)).draft.reduction).toBe(1);
  for (const overrides of [{mit:true}, {control_mode:'velocity'}, {servo:{velocity_kp:12}}, {drive:{control_mode:'mit'}}]) {
    const parameters = {...model.parameters, ...overrides};
    expect(modelErrors({...model, parameters}, schema, JSON.stringify(parameters)).parameters).toContain('机器人组件');
  }
  expect(invalidMotorProtocol({...motor, id:16}, models)).toBe(true);
  for (const master_id of [-1, 1.5, '17', 0x7ff, 0x800]) {
    expect(invalidMotorProtocol({...motor, protocol_config:{master_id}}, models)).toBe(true);
  }
});

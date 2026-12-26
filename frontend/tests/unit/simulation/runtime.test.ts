import {expect, test, vi} from 'vitest';
import type {Catalog, SceneDocument, Workspace} from '@/api';
import heavy from '../../../../configs/robots/assembly27-1.0.6.json';
import {browserDocument} from '@/simulation/runtime';
import {infantryScene} from '../../fixtures/simulation';

vi.mock('@/simulation/engine', async () => {
  const {controllers} = await import('@/simulation/site-files');
  return {controllers, infantryVersion: controllers.infantry};
});

function legacy(revision = '21bba6a2452a45a8') {
  const arm = heavy.hardware.devices.motors
    .filter(m => m.protocol_config)
    .map(({name, bus, id, joint, model}) => ({name, bus, id, joint, model}));
  const id = 'heavy-1';
  const template = {definition_id: 'heavy', version: '1.0.6', model_revision: revision,
    key: 'heavy-1_0_6', programs: ['heavyctrl']};
  const workspace = {templates:[template]} as unknown as Workspace;
  const catalog = {robots:[{...template, instance_id:id, motors:arm,
    remotes:[{name:'operator',serial_port:'operator'}]}]} as unknown as Catalog;
  const doc = {document:{id:'heavy-ordinary',robots:[{id,template:template.key,model_revision:revision}]}} as SceneDocument;
  return {doc,workspace,catalog};
}

test('keeps arm CAN ids and fills missing ranges without changing the saved assembly',()=>{
  const {doc,workspace,catalog} = legacy();
  const original = JSON.stringify({doc,workspace,catalog});
  const input = browserDocument(doc,workspace,catalog);
  const motors = input.document.robots[0].motors;
  expect(motors).toHaveLength(8);
  for (const m of motors) {
    expect(m.feedback?.master_id).toBe(0x10+m.id);
    // Unspecified ranges use the device model in the CAN decoder.
    const spec = heavy.hardware.devices.motors.find(x => x.joint === m.joint)!.protocol_config!;
    expect(m.feedback?.position_range_rad).toBe(spec.position_range_rad);
    expect(m.feedback?.velocity_range_rad_s).toBe(spec.velocity_range_rad_s);
  }
  expect(original).toBe(JSON.stringify({doc,workspace,catalog}));
});

test('preserves configured feedback and rejects unknown assemblies of a known version',()=>{
  const old = legacy();
  old.catalog.robots[0].motors[0].feedback = {master_id:55};
  const input = browserDocument(old.doc,old.workspace,old.catalog);
  expect(input.document.robots[0].motors[0].feedback?.master_id).toBe(55);
  const unknown = legacy('0000000000000000');
  expect(()=>browserDocument(unknown.doc,unknown.workspace,unknown.catalog)).toThrow(/尚未适配/);
});

test('the instance program selection overrides the template without modifying the saved scene', () => {
  const { editor: { saved, workspace }, catalog } = infantryScene('patrol', ['roboctrl', 'navigation']);
  saved.document.robots[0].programs = [];
  const before = structuredClone({ saved, workspace, catalog });

  const input = browserDocument(saved, workspace, catalog);

  expect(input.document.robots[0].lidar).toBe(true);
  expect(input.document.robots[0].programs).toEqual([]);
  expect({ saved, workspace, catalog }).toEqual(before);
});

test('robot and geometry IDs share a namespace', () => {
  const { editor: { saved, workspace }, catalog } = infantryScene();
  saved.document.objects = [{
    id: saved.document.robots[0].id,
    geometry: { kind: 'sphere', radius_m: 0.1 },
    translation_m: [0, 0, 0], yaw_rad: 0, mass_kg: null, color: '#ffffff',
  }];
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('实例标识');
});

test('a stale assembly cannot silently use the replacement template', () => {
  const { editor: { saved, workspace }, catalog } = infantryScene();
  workspace.templates[0].model_revision = 'replacement';
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('引用有变化');
});

test('the control channel must match the robot definition', () => {
  const { editor: { saved, workspace }, catalog } = infantryScene();
  catalog.robots[0].remotes[0].serial_port = 'operator';
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('缺少对应版本的遥控器定义');
});

test('an unsupported program is rejected before a worker can start', () => {
  const { editor: { saved, workspace }, catalog } = infantryScene('patrol', ['roboctrl', 'unknown']);
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('尚未支持的程序');
});

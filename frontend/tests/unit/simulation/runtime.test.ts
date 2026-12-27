import {expect, test, vi} from 'vitest';
import type {Catalog, Definition, SceneDocument, SceneObject, Workspace} from '@/api';
import heavy from '../../../../configs/robots/assembly27-1.0.6.json';
import heavy107 from '../../../../configs/robots/assembly27.json';
import manifest from '../../../../deploy/site/simulation.json';
import {browserDocument} from '@/simulation/runtime';
import {driveScene, infantryScene, registeredDriveScene} from '../../fixtures/simulation';

const worker = vi.hoisted(() => ({transforms:undefined as 1 | undefined}));
vi.mock('@/simulation/engine', async () => {
  const {controllers} = await import('@/simulation/site-files');
  return {
    controllers:{...controllers, get transforms() { return worker.transforms; }},
    infantryVersion:controllers.infantry,
  };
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

test.each([0, 0x7ff, 0x800, 1.5, 18])('rejects an invalid or repeated Heavy arm reply ID %s before launching the worker', master_id => {
  const {doc,workspace,catalog} = legacy();
  catalog.robots[0].motors[0].feedback = {master_id};
  expect(() => browserDocument(doc,workspace,catalog)).toThrow('CAN 反馈地址');
});

test('preserves configured feedback and rejects unknown assemblies of a known version',()=>{
  const old = legacy();
  old.catalog.robots[0].motors[0].feedback = {master_id:55};
  const input = browserDocument(old.doc,old.workspace,old.catalog);
  expect(input.document.robots[0].motors[0].feedback?.master_id).toBe(55);
  const unknown = legacy('0000000000000000');
  expect(()=>browserDocument(unknown.doc,unknown.workspace,unknown.catalog)).toThrow(/尚未适配/);
});

test('the published and copied assembly use their own motors without leaking private options', () => {
  const {editor:{saved, workspace}, catalog} = driveScene();
  const copy = workspace.templates[1];
  const arm = copy.motors![0];
  Object.assign(arm, {protocol_config:{mit:true}, calibration:{zero:1}});
  Object.assign(arm.feedback!, {mit:true, timeout_ticks:2000});
  copy.motors!.reverse();
  saved.document.robots.push({...saved.document.robots[1], id:'second'});
  const before = structuredClone({saved, workspace, catalog});
  const input = browserDocument(saved, workspace, catalog);
  const [base, first, second] = input.document.robots;
  expect(input.requiresDamiaoDrives).toBe(true);
  expect(base.motors[0].drive).toEqual({control_mode:'mit'});
  expect(first.model_revision).toBe(copy.model_revision);
  expect(first.motors[1]).toEqual({
    name:'arm', model:'DM_J4310', bus:'can0', id:1, joint:'elbow',
    feedback:{master_id:21, position_range_rad:12.5, velocity_range_rad_s:30},
    drive:{control_mode:'position_force', servo:{position_kp:12, velocity_ki:0}},
  });
  expect(input.catalog.robots.map(r => r.instance_id)).toEqual(['base', 'copy', 'second']);
  expect(input.catalog.robots[1].motors).toEqual(first.motors);
  expect(first.motors[1].drive?.servo).not.toBe(second.motors[1].drive?.servo);
  expect(first.motors[1].feedback).not.toBe(arm.feedback);
  expect({saved, workspace, catalog}).toEqual(before);
});

test('an absent motor list uses the old catalog while an explicit empty list stays empty', () => {
  const {editor:{saved, workspace}, catalog} = driveScene();
  saved.document.robots.splice(1);
  const base = workspace.templates[0];
  delete base.motors;
  const input = browserDocument(saved, workspace, catalog);
  expect(input.document.robots[0].motors[0].drive).toEqual({control_mode:'mit'});
  expect(input.requiresDamiaoDrives).toBeFalsy();
  base.motors = [];
  expect(browserDocument(saved, workspace, catalog).document.robots[0].motors).toEqual([]);
});

test('a verified registered Heavy and a tuned copy keep their own revisions and motor settings on one geometry', () => {
  const {editor:{saved, workspace}, catalog} = registeredDriveScene();
  const [base, copy] = workspace.templates;
  // A live instance of the copy can precede the registered default in the directory.
  catalog.robots.unshift({...catalog.robots[0], instance_id:'copy', visual:copy.visual, motors:copy.motors!, remotes:[]});
  const input = browserDocument(saved, workspace, catalog);
  expect(input.document.robots.map(r => r.model_revision)).toEqual([base.model_revision, copy.model_revision]);
  expect(input.catalog.robots.map(d => d.visual?.model_revision)).toEqual([base.model_revision, copy.model_revision]);
  expect(input.catalog.robots.map(d => d.visual?.geometry_revision)).toEqual([base.visual!.geometry_revision, base.visual!.geometry_revision]);
  expect(input.document.robots.map(r => r.motors[0].drive)).toEqual([base.motors![0].drive, copy.motors![0].drive]);
  expect(input.requiresDamiaoDrives).toBe(true);
});

test('the registered Heavy 1.0.7 copy changes just one of twelve motors and keeps the original feedback addresses', () => {
  const {editor:{saved, workspace}, catalog} = registeredDriveScene();
  const [base, copy] = workspace.templates;
  const motors = heavy107.hardware.devices.motors.map<Definition['motors'][number]>(
    ({name, model, id, bus, joint, protocol_config}) => {
      if (!protocol_config) return {name, model, id, bus, joint};
      const {mit, master_id, position_range_rad, velocity_range_rad_s} = protocol_config;
      return {name, model, id, bus, joint, feedback:{master_id, position_range_rad, velocity_range_rad_s},
        drive:{control_mode:mit ? 'mit' : 'velocity'}};
    });
  catalog.robots[0].motors = motors;
  base.motors = structuredClone(motors).reverse();
  copy.motors = structuredClone(motors);
  // The same f32 appears in the public catalog and database response.
  catalog.robots[0].motors.find(m => m.joint === 'arm_left_shoulder')!.feedback!.position_range_rad = 18.849;
  const target = copy.motors.find(m => m.joint === 'arm_left_elbow')!;
  target.drive = {control_mode:'position_velocity', servo:{velocity_kp:1.5}};
  const [original, tuned] = browserDocument(saved, workspace, catalog).document.robots;
  expect(original.motors).toEqual(base.motors);
  expect(tuned.motors).toHaveLength(12);
  expect(tuned.motors).toEqual(copy.motors);
  expect(original.motors.find(m => m.name === target.name)?.drive).toEqual({control_mode:'mit'});
  expect(tuned.motors.find(m => m.name === target.name)).toMatchObject({
    bus:'can0', id:3, feedback:{master_id:21}, drive:target.drive,
  });
});

test('a registered default only needs drive capability for settings beyond its original mode', () => {
  const {editor:{saved, workspace}, catalog} = registeredDriveScene();
  saved.document.robots.splice(1);
  const motor = workspace.templates[0].motors![0];
  expect(browserDocument(saved, workspace, catalog).requiresDamiaoDrives).toBeFalsy();
  motor.drive = {control_mode:'velocity'};
  expect(browserDocument(saved, workspace, catalog).requiresDamiaoDrives).toBe(true);
  motor.drive = {control_mode:'mit', servo:{position_kp:1}};
  expect(browserDocument(saved, workspace, catalog).requiresDamiaoDrives).toBe(true);
});

test.each(['catalog revision', 'catalog geometry', 'catalog URL', 'catalog hash', 'base geometry', 'base motor', 'copy revision'])(
  'a registered copy cannot bypass a mismatched %s', problem => {
    const {editor:{saved, workspace}, catalog} = registeredDriveScene();
    const [base, copy] = workspace.templates;
    saved.document.robots.shift();
    const source = catalog.robots[0].visual!;
    switch (problem) {
      case 'catalog revision': source.model_revision = copy.model_revision!; break;
      case 'catalog geometry': delete source.geometry_revision; break;
      case 'catalog URL': source.url = '/wrong.glb'; break;
      case 'catalog hash': source.source_sha256 = 'b'.repeat(64); break;
      case 'base geometry': base.visual!.geometry_revision = 'unknown'; break;
      case 'base motor': base.motors![0].id += 1; break;
      case 'copy revision':
        copy.model_revision = copy.visual!.model_revision = saved.document.robots[0].model_revision = base.model_revision!;
        break;
    }
    expect(() => browserDocument(saved, workspace, catalog)).toThrow('尚未适配');
  },
);

test('the Heavy 1.0.6 compatibility list authorizes only the original snapshot without a geometry reference', () => {
  const {editor:{saved, workspace}, catalog} = registeredDriveScene();
  const old = '21bba6a2452a45a8';
  const definition = catalog.robots[0];
  definition.version = '1.0.6';
  definition.visual!.geometry_revision = old;
  for (const template of workspace.templates) {
    template.version = definition.version;
    template.visual!.geometry_revision = old;
  }
  saved.document.robots.shift();
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('尚未适配');
});

test('registered Heavy 1.0.6 and its copy inherit historical sequential IDs only for missing addresses', () => {
  const {editor:{saved, workspace}, catalog} = registeredDriveScene();
  const [base, copy] = workspace.templates;
  const source = catalog.robots[0];
  const geometry = manifest.controllers.revisions['heavy@1.0.6'];
  base.model_revision = base.visual!.model_revision = saved.document.robots[0].model_revision = '21bba6a2452a45a8';
  source.version = base.version = copy.version = '1.0.6';
  base.visual!.geometry_revision = copy.visual!.geometry_revision = geometry;
  source.visual = structuredClone(base.visual);
  // The second motor has sequential ID 18, but current defaults use 19.
  const motors = legacy().catalog.robots[0].motors;
  for (const motor of motors) motor.drive = {control_mode:'velocity'};
  motors[0].feedback = {master_id:55};
  source.motors = motors;
  base.motors = structuredClone(motors);
  copy.motors = structuredClone(motors);
  copy.motors[1].drive = {control_mode:'position_force'};
  for (const robot of browserDocument(saved, workspace, catalog).document.robots) {
    expect(robot.motors[0].feedback?.master_id).toBe(55);
    for (const motor of robot.motors.slice(1)) expect(motor.feedback?.master_id).toBe(16 + motor.id);
  }
});

test.each([
  'missing geometry reference', 'incorrect geometry', 'changed URL', 'missing source hash', 'changed hash',
  'wrong default version', 'missing default snapshot', 'missing pin', 'changed preview revision',
  'missing axes', 'duplicate axis', 'different model', 'different address', 'different bus',
  'different joint', 'different feedback address', 'different feedback range', 'drive on DJI motor',
  'catalog URL mismatch', 'catalog hardware mismatch',
])('rejects an unverified drive copy with %s', problem => {
  const {editor:{saved, workspace}, catalog} = driveScene();
  const [base, copy] = workspace.templates;
  const arm = copy.motors![0];
  switch (problem) {
    case 'missing geometry reference': delete copy.visual!.geometry_revision; break;
    case 'incorrect geometry': copy.visual!.geometry_revision = 'unknown'; break;
    case 'changed URL': copy.visual!.url = '/other.glb'; break;
    case 'missing source hash': delete copy.visual!.source_sha256; break;
    case 'changed hash': copy.visual!.source_sha256 = 'b'.repeat(64); break;
    case 'wrong default version': base.version = '1.0.6'; break;
    case 'missing default snapshot': workspace.templates.shift(); break;
    case 'missing pin': delete saved.document.robots[1].model_revision; break;
    case 'changed preview revision': copy.visual!.model_revision = base.model_revision!; break;
    case 'missing axes': delete copy.motors; break;
    case 'duplicate axis': copy.motors![1] = arm; break;
    case 'different model': arm.model = 'DM_J8009P'; break;
    case 'different address': arm.id++; break;
    case 'different bus': arm.bus = 'can2'; break;
    case 'different joint': arm.joint = 'shoulder'; break;
    case 'different feedback address': arm.feedback!.master_id = 30; break;
    case 'different feedback range': arm.feedback!.velocity_range_rad_s = 45; break;
    case 'drive on DJI motor': copy.motors![1].drive = arm.drive; break;
    case 'catalog URL mismatch': catalog.robots[0].visual!.url = '/other.glb'; break;
    case 'catalog hardware mismatch': catalog.robots[0].motors[0].id++; break;
  }
  saved.document.robots.shift();
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('尚未适配');
});

test.each([
  {control_mode:'position_force', servo:{position_kp:-1}},
  {control_mode:'mit', master_id:123},
  {control_mode:'velocity', servo:{unknown:1}},
  {control_mode:'other'},
])('invalid drive configuration never reaches the worker (%j)', drive => {
  const {editor:{saved, workspace}, catalog} = driveScene();
  Object.assign(workspace.templates[1].motors![0], {drive});
  expect(() => browserDocument(saved, workspace, catalog)).toThrow('驱动配置无效');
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

function sceneWithObject() {
  const {editor:{saved, workspace}, catalog} = infantryScene();
  const robot = saved.document.robots[0];
  robot.programs = ['roboctrl'];
  const box: SceneObject = {
    id:'crate', geometry:{kind:'box', size_m:[1, 2, 3]}, color:'#ffffff', mass_kg:null,
    translation_m:[3, 2, 1], yaw_rad:Math.PI / 2,
  };
  saved.document.objects = [box];
  return {robot, box, compile:() => browserDocument(saved, workspace, catalog).document};
}

test('older workers accept translation and yaw with omitted or explicit default transforms', () => {
  const {robot, box, compile} = sceneWithObject();
  robot.yaw_rad = -.25;
  expect(compile().robots[0]).toMatchObject(robot);
  for (const entity of [robot, box]) {
    entity.roll_rad = 0;
    entity.pitch_rad = -0;
    entity.scale = [1, 1, 1];
  }
  expect(compile()).toMatchObject({robots:[robot], objects:[box]});
});

test.each([
  ['robot', {roll_rad:.25}, 'X 轴旋转'], ['robot', {pitch_rad:-.5}, 'Y 轴旋转'], ['robot', {scale:[2, 2, 2]}, '缩放'],
  ['box', {roll_rad:-.25}, 'X 轴旋转'], ['box', {pitch_rad:.5}, 'Y 轴旋转'], ['box', {scale:[1, 1, .5]}, '缩放'],
] as const)('older workers reject an unsupported %s transform %j before startup', (target, transform, field) => {
  const scene = sceneWithObject();
  const entity = scene[target];
  Object.assign(entity, transform);
  expect(scene.compile).toThrow(new RegExp(entity.id + '.*' + field + '.*升级浏览器仿真模块'));
});

test('a transform-aware worker receives the full robot and object poses', ({onTestFinished}) => {
  worker.transforms = 1;
  onTestFinished(() => { worker.transforms = undefined; });
  const {robot, box, compile} = sceneWithObject();
  Object.assign(robot, {roll_rad:.25, pitch_rad:-.2, scale:[2, 2, 2]});
  Object.assign(box, {roll_rad:-.3, pitch_rad:.5, scale:[.5, 2, 1]});
  const expected = structuredClone({robots:[robot], objects:[box]});
  expect(compile()).toMatchObject(expected);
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

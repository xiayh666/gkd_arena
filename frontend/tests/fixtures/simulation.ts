import type { Catalog, Definition, SceneDocument, Workspace } from '@/api';
import manifest from '../../../deploy/site/simulation.json';

// Exercise the public controller contract without loading any Worker binary.
export function infantryScene(id = 'practice', programs = ['roboctrl']) {
  const { infantry: version, lidar: revision } = manifest.controllers;
  const robot = 'infantry-1';
  const template = { key: 'infantry', definition_id: 'infantry', version, model_revision: revision, programs };
  const saved: SceneDocument = {
    key: id,
    revision: 'r1',
    document: {
      id,
      robots: [{
        id: robot, template: template.key, translation_m: [0, 0, 0], yaw_rad: 0,
        model_revision: revision, programs: null,
      }],
    },
  };
  const workspace: Workspace = {
    id: 'project', loaded_scene: id, loaded_revision: saved.revision,
    scenes: [{ key: id, id, revision: saved.revision, robot_count: 1 }],
    templates: [template],
  };
  const catalog: Catalog = {
    scene_id: id,
    device_models: [],
    robots: [{
      instance_id: robot, definition_id: template.definition_id, version,
      motors: [], imus: [], programs: [], can_buses: ['can0'], serial_ports: ['serial1'],
      remotes: [{ name: 'operator', serial_port: 'serial1' }],
    }],
  };
  return { editor: { draft: saved.document, saved, workspace }, catalog };
}

// One published Heavy and a frozen copy share a mesh. Their drive settings
// and snapshot identities remain independent.
export function driveScene() {
  const scene = infantryScene('arms', ['heavyctrl']);
  const {editor:{draft, workspace}, catalog} = scene;
  const revision = manifest.controllers.revisions['heavy@1.0.7'];
  const visual = {model_revision:revision, url:'/assets/robots/arm.glb', source_sha256:'a'.repeat(64),
    up_axis:'Z', triangles:1, nodes:['elbow'], joint_meshes:{elbow:['arm']}};
  const motors: Definition['motors'] = [
    {name:'arm', model:'DM_J4310', bus:'can0', id:1, joint:'elbow',
      feedback:{master_id:21, position_range_rad:12.5, velocity_range_rad_s:30}, drive:{control_mode:'mit'}},
    {name:'wheel', model:'DJI_M3508', bus:'can1', id:1, joint:'wheel'},
  ];
  const base = {
    ...workspace.templates[0], key:'heavy', definition_id:'heavy', version:'1.0.7', variant_id:'default',
    model_revision:revision, motors, visual,
  };
  catalog.robots[0] = {...catalog.robots[0], definition_id:base.definition_id, version:base.version,
    instance_id:'base', remotes:[{name:'operator', serial_port:'operator'}], serial_ports:['operator'],
    visual:structuredClone(visual), motors:structuredClone(motors)};
  const model_revision = '1234567890abcdef';
  const copy = {...structuredClone(base), variant_id:'drive', model_revision, key:base.key + '@drive@' + model_revision,
    visual:{...structuredClone(visual), model_revision, geometry_revision:revision}};
  copy.motors[0].drive = {control_mode:'position_force', servo:{position_kp:12, velocity_ki:0}};
  workspace.templates = [base, copy];
  const robot = draft.robots[0];
  draft.robots = [
    {...robot, id:'base', template:base.key, model_revision:base.model_revision},
    {...robot, id:'copy', template:copy.key, model_revision:copy.model_revision},
  ];
  return scene;
}

// Registration snapshots the hardware separately from the published GLB.
// The template and catalog independently expose the verified base revision.
export function registeredDriveScene() {
  const scene = driveScene();
  const {editor:{draft, workspace}, catalog} = scene;
  const base = workspace.templates[0];
  const model_revision = '2268a22200bb8bbb';
  base.visual = {...base.visual!, geometry_revision:base.model_revision!, model_revision};
  base.model_revision = model_revision;
  draft.robots[0].model_revision = model_revision;
  catalog.robots[0].visual = structuredClone(base.visual);
  return scene;
}

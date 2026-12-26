import type { Catalog, SceneDocument, Workspace } from '@/api';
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

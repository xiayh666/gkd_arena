import {teachingTitle} from '../teaching/labels';
import {supportsTeaching} from '../robots/robot-definition';
import type {Catalog, Definition, Robot, SceneDraft, SceneInstance, SceneObject, SceneWorld, Status, Workspace} from '../api';

export type ObjectId = string | null;
type Template = Workspace['templates'][number];
type Entity = {
  /** Scene-local selection. null is the scene root. */
  id: ObjectId;
  label: string;
  /** Mount identity, scoped to this project, scene and source, never just a model name. */
  key: string;
};
export type RobotEntity = Entity & {
  kind: 'robot';
  id: string;
  instance: SceneInstance;
  template?: Template;
  /** A display definition may be available before the scene has been loaded. */
  definition?: Definition;
  /** Only an exact match in the applied scene provides an endpoint. */
  endpoint?: Definition;
  runtime?: Robot;
  programs: string[];
  parts: Record<string,string[]>;
};
export type SceneEntity =
  | (Entity & {kind: 'scene'; id: null})
  | (Entity & {kind: 'world'; id: '@world'; world: SceneWorld})
  | (Entity & {kind: 'object'; id: string; object: SceneObject})
  | RobotEntity;

export interface ObjectSource {
  draft: SceneDraft | null;
  workspace: Workspace | null;
  sceneKey?: string;
  applied: boolean;
  dirty: boolean;
  live: Status['scene'];
  catalog: Catalog | null;
}

function unique<T>(values: T[]) {
  return values.length === 1 ? values[0] : undefined;
}

// Selection, panel discovery and runtime routing all consume this projection.
// The scene document stays the only editable copy. No capability state is saved to it.
export function sceneObjects({draft, workspace, sceneKey, applied, dirty, live, catalog}: ObjectSource) {
  const scope = JSON.stringify([workspace?.id, sceneKey, draft?.id]);
  const bound = !!draft && applied && !dirty && draft.id === live.id;
  const root: SceneEntity = {kind:'scene', key:scope, id:null, label:draft?.id ?? live.id};
  const entities: SceneEntity[] = [root];
  if (draft?.world) entities.push({kind:'world', id:'@world', key:scope + '/@world', label:'场地', world:draft.world});
  const robots = (draft?.robots ?? []).map((instance): RobotEntity => {
    const {id} = instance;
    const template = workspace?.templates.find(t => t.key === instance.template);
    const compatible = template && (!instance.model_revision || instance.model_revision === template.model_revision);
    const matches = compatible ? catalog?.robots.filter(r =>
      r.definition_id === template.definition_id && r.version === template.version) ?? [] : [];
    const exact = unique(matches.filter(r => r.instance_id === id));
    const runtime = bound && compatible
      ? unique(live.robots.filter(r => r.instance_id === id && r.definition_id === template.definition_id))
      : undefined;
    const endpoint = runtime && catalog?.scene_id === live.id &&
      (!template?.visual?.geometry_revision || exact?.visual?.model_revision === template.model_revision)
      ? exact : undefined;
    // Before launch, the directory may contain only the base definition or
    // several live instances of it. Display the selected snapshot's axes.
    // Only the applied instance can provide an endpoint or runtime defaults.
    const metadata = exact ?? unique(matches) ?? (template?.motors && matches.find(r =>
      (r.visual?.geometry_revision ?? r.visual?.model_revision) === (template.visual?.geometry_revision ?? template.model_revision)));
    const definition = !endpoint && metadata && template?.motors
      ? {...metadata, instance_id:id, motors:template.motors, visual:template.visual ?? metadata.visual}
      : metadata;
    const programs = instance.programs ?? template?.programs ?? runtime?.programs.map(p => p.id) ?? [];
    const visual = template?.visual ?? definition?.visual;
    const parts:Record<string,string[]> = Object.create(null);
    if (visual && (!instance.model_revision || instance.model_revision === visual.model_revision)) {
      for (const {name,joint} of definition?.motors ?? []) {
        const names = visual.joint_meshes?.[joint] ?? visual.part_meshes?.[joint];
        if (names?.length) parts[name] = names;
      }
    }
    return {
      parts, id, kind:'robot', label:id, instance, template, definition, runtime, endpoint, programs,
      key:JSON.stringify([scope, id, instance.template, instance.model_revision]),
    };
  });
  entities.push(...robots);
  for (const object of draft?.objects ?? []) {
    entities.push({kind:'object', id:object.id, label:object.id, key:scope + '/object/' + object.id, object});
  }
  const byId = new Map(entities.map(e => [e.id,e]));
  return {scope, bound, root, robots, entities, byId};
}
export type ObjectGraph = ReturnType<typeof sceneObjects>;

export type ObjectPanel = 'inspector' | 'devices' | 'remote' | 'teaching' | 'navigation';
export type ObjectSection = 'pose' | 'appearance' | 'physics' | 'programs';
export type CapabilityId = ObjectPanel | ObjectSection;

export type SceneCapability = {
  id: CapabilityId;
  label: string;
  panel: ObjectPanel;
  section?: ObjectSection;
  supports: (target:SceneEntity) => boolean;
};
const isRobot = (entity: SceneEntity) => entity.kind === 'robot';

// A panel and any inspector sections it exposes use the same object predicates in
// the hierarchy, viewport, toolbar and target picker. No robot model names here.
export const sceneCapabilities: readonly SceneCapability[] = [
  {id:'inspector', label:'属性', panel:'inspector', supports:() => true},
  {id:'pose', label:'初始位姿', panel:'inspector', section:'pose', supports:e => e.kind === 'robot' || e.kind === 'object'},
  {id:'appearance', label:'几何与外观', panel:'inspector', section:'appearance', supports:e => e.kind === 'object'},
  {id:'physics', label:'物理', panel:'inspector', section:'physics', supports:e => e.kind === 'object' || e.kind === 'world'},
  {id:'programs', label:'实例程序', panel:'inspector', section:'programs', supports:e => e.kind === 'robot' && !!(e.template?.programs.length || e.runtime?.programs.length)},
  {id:'devices', label:'设备连接', panel:'devices', supports:e => isRobot(e) && !!e.definition &&
    !!(e.definition.motors.length || e.definition.imus.length || e.definition.remotes.length ||
      e.definition.electromagnets?.length || e.definition.can_buses.length || e.definition.serial_ports.length)},
  {id:'remote', label:'遥控器', panel:'remote', supports:e => isRobot(e) && !!e.definition?.remotes.length},
  {id:'teaching', label:teachingTitle, panel:'teaching', supports:e => isRobot(e) &&
    !!e.definition?.remotes.length && supportsTeaching(e.definition)},
  {id:'navigation', label:'导航视图', panel:'navigation', supports:e => isRobot(e) &&
    (e.programs.includes('navigation') || !!e.template?.programs.includes('navigation') ||
      !!e.runtime?.programs.some(p => p.id === 'navigation'))},
];
export function capabilitiesFor(target: SceneEntity) {
  return sceneCapabilities.filter(tool => tool.supports(target));
}
export function capability(id: CapabilityId) {
  return sceneCapabilities.find(tool => tool.id === id)!;
}
export function targetsFor(graph: ObjectGraph, panel: ObjectPanel) {
  return graph.entities.filter(capability(panel).supports);
}
export type OpenTool = (target: SceneEntity, tool: CapabilityId | 'locate') => void;


export function motorsAtMesh(target: SceneEntity, mesh?:string) {
  if (!mesh || target.kind!=='robot') return [];
  return Object.entries(target.parts).filter(([,names])=>names.includes(mesh)).map(([name])=>name);
}

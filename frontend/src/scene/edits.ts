import {scaleAlong, validScale} from './transform';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type {ObjectGeometry, SceneDraft, SceneInstance, SceneObject, SceneTransform, Workspace} from '../api';

type Item = SceneInstance | SceneObject;

// Canonical identities match storage. Moving a handle back to the default
// must not leave a legacy scene dirty solely because a field was omitted.
function transformed(item:Item, value:Partial<SceneTransform>) {
  const next = {...item, ...value};
  if (next.roll_rad === 0) delete next.roll_rad;
  if (next.pitch_rad === 0) delete next.pitch_rad;
  if (next.scale?.length === 3 && next.scale.every(x => x === 1)) delete next.scale;
  return next;
}

type Target = {id: string | null};
export type SceneEdit =
  | {type:'addRobot'; key:string}
  | {type:'addObject'; geometry:ObjectGeometry}
  | {type:'ground'; field:'ground_friction' | 'ground_rolling_resistance'; value:number | null}
  | {type:'paste'}
  | Target & (
    | {type:'copy' | 'cut' | 'duplicate' | 'remove'}
    | {type:'rename'; name:string}
    | {type:'pose'; value:Partial<SceneTransform>}
    | {type:'coordinate' | 'scale'; axis:number; value:number}
    | {type:'reset'; part:'position' | 'rotation' | 'scale' | 'both' | 'all'}
    | {type:'object'; value:Partial<Pick<SceneObject, 'mass_kg' | 'color'>>}
    | {type:'dimension'; axis:number | 'radius' | 'height'; value:number}
    | {type:'template' | 'variant'; key:string}
    | {type:'programs'; all:boolean}
    | {type:'program'; program:string; enabled?:boolean}
  );

export type SceneClipboard = {item:Item; cut:boolean};
export interface EditResult {
  draft: SceneDraft;
  clipboard: SceneClipboard | null;
  // Omitted keeps the current selection, null selects the scene root.
  selection?: string | null;
}
export class EditIssue extends Data.TaggedError('EditIssue')<{message:string}> {}
const reject = (message:string) => Effect.fail(new EditIssue({message}));

// Robots and geometry share a namespace, including after undoing a cut.
// Keep the suffix intact even when a duplicate starts with a 64-character ID.
function nextId(draft: SceneDraft, base:string, reuse = false) {
  const taken = new Set([...draft.robots, ...(draft.objects ?? [])].map(item => item.id));
  if (reuse && !taken.has(base)) return base;
  for (let n = 1; ; n++) {
    const id = base.slice(0, 63 - String(n).length) + '-' + n;
    if (!taken.has(id)) return id;
  }
}

export function identifierIssue(draft:SceneDraft, previous:string, name:string) {
  const id = name.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
    return '实例标识只能包含字母、数字、短横线或下划线，长度为1至64。';
  if (id !== previous && (draft.robots.some(r => r.id === id) || draft.objects?.some(o => o.id === id)))
    return '实例标识已存在。';
}

export const applyEdit = Effect.fn('Scene.applyEdit')(function*(
  draft: SceneDraft, templates: Workspace['templates'], clipboard: SceneClipboard | null, action: SceneEdit,
): Effect.fn.Return<EditResult, EditIssue> {
  const current = (key:string) => templates.find(t => t.key === key && t.is_current !== false);
  const insert = (item:Item, keep = clipboard): EditResult => ({
    draft: 'geometry' in item
      ? {...draft, objects:[...(draft.objects ?? []), item]}
      : {...draft, robots:[...draft.robots, item]},
    clipboard:keep, selection:item.id,
  });
  switch (action.type) {
    case 'addRobot': {
      const template = current(action.key);
      if (!template) return yield* reject('当前工程没有可用机器人引用。');
      return insert({id:nextId(draft, 'robot'), template:template.key, model_revision:template.model_revision ?? null,
        translation_m:[0, 0, 0], yaw_rad:0, programs:null});
    }
    case 'addObject': {
      const geometry = action.geometry;
      const height = geometry.kind === 'box' ? geometry.size_m[2] :
        geometry.kind === 'sphere' ? geometry.radius_m * 2 : geometry.height_m;
      return insert({id:nextId(draft, geometry.kind), geometry, translation_m:[0, 0, height / 2], yaw_rad:0,
        color:'#8f9eaf', mass_kg:null});
    }
    case 'ground':
      return {draft:{...draft, [action.field]:action.value}, clipboard};
    case 'paste':
      if (!clipboard) return yield* reject('请先复制或剪切场景对象。');
      return insert({...structuredClone(clipboard.item), id:nextId(draft, clipboard.item.id, clipboard.cut)},
        clipboard.cut ? null : clipboard);
  }

  const item = draft.robots.find(r => r.id === action.id) ?? draft.objects?.find(o => o.id === action.id);
  if (!item) return yield* reject('场景对象已不存在，请重新选择。');
  const replace = (next:Item, selection?:string): EditResult => ({
    draft: 'geometry' in next
      ? {...draft, objects:draft.objects?.map(o => o === item ? next : o)}
      : {...draft, robots:draft.robots.map(r => r === item ? next : r)},
    clipboard, selection,
  });
  switch (action.type) {
    case 'duplicate':
      return insert({...structuredClone(item), id:nextId(draft, item.id)});
    case 'copy':
      return {draft, clipboard:{item:structuredClone(item), cut:false}};
    case 'cut':
    case 'remove':
      return {
        draft:'geometry' in item
          ? {...draft, objects:draft.objects?.filter(o => o !== item)}
          : {...draft, robots:draft.robots.filter(r => r !== item)},
        clipboard:action.type === 'cut' ? {item:structuredClone(item), cut:true} : clipboard,
        selection:null,
      };
    case 'rename': {
      const id = action.name.trim();
      const issue = identifierIssue(draft, item.id, id);
      if (issue) return yield* reject(issue);
      return replace({...item, id}, id);
    }
    case 'pose': {
      const next = transformed(item, action.value);
      if (![...next.translation_m, next.roll_rad ?? 0, next.pitch_rad ?? 0, next.yaw_rad].every(Number.isFinite))
        return yield* reject('位置和旋转角必须为有限数值。');
      if (!validScale(next)) return yield* reject('缩放比例与模型不匹配。');
      return replace(next);
    }
    case 'scale': {
      if (![0, 1, 2].includes(action.axis)) return yield* reject('缩放轴无效。');
      const next = transformed(item, {scale:scaleAlong(item, action.axis, action.value)});
      if (!validScale(next)) return yield* reject('缩放比例应在 0.01 和 100 之间。');
      return replace(next);
    }
    case 'coordinate': {
      if (![0, 1, 2].includes(action.axis) || !Number.isFinite(action.value)) return yield* reject('位置无效。');
      const translation_m: SceneTransform['translation_m'] = [...item.translation_m];
      translation_m[action.axis] = action.value;
      return replace({...item, translation_m});
    }
    case 'reset': {
      const next = {...item};
      const {part} = action;
      if (part === 'position' || part === 'both' || part === 'all') next.translation_m = [0, 0, 0];
      if (part === 'rotation' || part === 'both' || part === 'all') {
        delete next.roll_rad;
        delete next.pitch_rad;
        next.yaw_rad = 0;
      }
      if (part === 'scale' || part === 'all') delete next.scale;
      return replace(next);
    }
    case 'dimension': {
      if (!('geometry' in item)) return yield* reject('请重新选择物体。');
      const {geometry} = item;
      const {axis, value} = action;
      if (axis === 'radius' && geometry.kind !== 'box')
        return replace({...item, geometry:{...geometry, radius_m:value}});
      if (axis === 'height' && geometry.kind === 'cylinder')
        return replace({...item, geometry:{...geometry, height_m:value}});
      if (typeof axis === 'number' && [0, 1, 2].includes(axis) && geometry.kind === 'box') {
        const size_m: SceneTransform['translation_m'] = [...geometry.size_m];
        size_m[axis] = value;
        return replace({...item, geometry:{...geometry, size_m}});
      }
      return yield* reject('几何类型已变更，请重新选择。');
    }
    case 'object':
      if (!('geometry' in item)) return yield* reject('请重新选择物体。');
      return replace({...item, ...action.value, id:item.id});
    case 'template':
    case 'variant':
    case 'programs':
    case 'program': {
      if (!('template' in item)) return yield* reject('请重新选择机器人。');
      const template = templates.find(t => t.key === item.template);
      if (action.type === 'template' || action.type === 'variant') {
        const next = current(action.key);
        if (!next) return yield* reject('当前工程没有可用机器人引用。');
        if (action.type === 'variant' && (next.definition_id !== template?.definition_id || next.version !== template.version))
          return yield* reject('请选择同一机器人版本的 PROTO。');
        return replace({...item, template:next.key, model_revision:next.model_revision ?? null, programs:null});
      }
      if (action.type === 'programs' && action.all) return replace({...item, programs:null});
      if (!template) return yield* reject('请先选择有效的机器人引用。');
      const programs = new Set(item.programs ?? template.programs);
      if (action.type === 'program') {
        if (!template.programs.includes(action.program)) return yield* reject('程序已不存在，请重新选择。');
        if (action.enabled ?? !programs.has(action.program)) programs.add(action.program);
        else programs.delete(action.program);
      }
      return replace({...item, programs:[...programs]});
    }
  }
});

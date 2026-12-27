import type {ObjectGeometry, SceneTransform} from '../api';

export const scaleRange = {minimum:0.01, maximum:100} as const;
export const rotationKeys = ['roll_rad', 'pitch_rad', 'yaw_rad'] as const;
type Scale = NonNullable<SceneTransform['scale']>;
type Scalable = {scale?:Scale; geometry?:ObjectGeometry};

export function scaleConstraint(entity:Scalable) {
  switch (entity.geometry?.kind) {
    case 'box': return 'free';
    case 'cylinder': return 'radial';
    default: return 'uniform';
  }
}

export function validScale(entity:Scalable) {
  const {scale} = entity;
  if (!scale) return true;
  if (scale.length !== 3 || !scale.every(n => n >= scaleRange.minimum && n <= scaleRange.maximum)) return false;
  const [x, y, z] = scale;
  switch (scaleConstraint(entity)) {
    case 'uniform': return x === y && x === z;
    case 'radial': return x === y;
    case 'free': return true;
  }
}

// The editor, imported documents, and the physics engine share these shape
// constraints. A cylinder can change height independently of its radius.
export function scaleAlong(entity:Scalable, axis:number, value:number):Scale {
  const scale:Scale = entity.scale ? [...entity.scale] : [1, 1, 1];
  const constraint = scaleConstraint(entity);
  if (constraint === 'uniform') return [value, value, value];
  if (constraint === 'radial' && axis !== 2) return [value, value, scale[2]];
  scale[axis] = value;
  return scale;
}

// TransformControls reports absolute local scales measured from pointer-down.
// Project the active handles onto the same constraints used by the inspector.
export function scaleFromDrag(entity:Scalable, handle:string | null, proposed:Scale, snap:boolean):Scale {
  const start:Scale = entity.scale ?? [1, 1, 1];
  if (!handle || !['X','Y','Z','XY','XZ','YZ','XYZ'].includes(handle)) return start;
  const {minimum, maximum} = scaleRange;
  const clamp = (value:number) => Math.max(minimum, Math.min(maximum, value));
  const quantize = (value:number) => snap ? Math.round(value * 10) / 10 : value;
  const axes = [0, 1, 2].filter(i => handle.includes('XYZ'[i]));
  if (!axes.every(i => Number.isFinite(proposed[i])) || axes.every(i => proposed[i] === start[i]))
    return start;

  // The center handle scales the entire shape proportionally, even when the
  // user hits a range limit. Snapping each component would distort the shape.
  if (handle === 'XYZ') {
    const factor = Math.max(minimum / Math.min(...start),
      Math.min(maximum / Math.max(...start), quantize(proposed[0] / start[0])));
    return [clamp(start[0] * factor), clamp(start[1] * factor), clamp(start[2] * factor)];
  }

  const constraint = scaleConstraint(entity);
  const groups = constraint === 'uniform' ? [[0, 1, 2]] : constraint === 'radial' ? [[0, 1], [2]] : [[0], [1], [2]];
  let scale = start;
  for (const group of groups) {
    const active = group.filter(i => axes.includes(i));
    if (!active.length) continue;
    const value = active.reduce((sum, i) => sum + proposed[i], 0) / active.length;
    scale = scaleAlong({...entity, scale}, active[0], clamp(quantize(value)));
  }
  return scale;
}

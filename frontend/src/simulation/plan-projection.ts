import {Euler, Matrix4, Quaternion} from 'three';
import type {SceneInstance, SceneObject} from '../api';
import type {BodyPose} from './runtime';

type Point = [number, number];
const signs = [-1,1];
// Use the same circular tessellation as the 3D cylinder.
const ring = Array.from({length:32}, (_,i) => [Math.cos(i*Math.PI/16), Math.sin(i*Math.PI/16)]);

function outline(points: Point[]) {
  // Monotone chains discard interior corners and the hidden cylinder rim.
  const half = (vertices: Point[]) => {
    const line: Point[] = [];
    for (const p of vertices) {
      while (line.length >= 2) {
        const a = line[line.length-2], b = line[line.length-1];
        if ((b[0]-a[0])*(p[1]-a[1]) > (b[1]-a[1])*(p[0]-a[0])) break;
        line.pop();
      }
      line.push(p);
    }
    line.pop();
    return line;
  };
  points.sort(([x,y],[u,v]) => x-u || y-v);
  return half(points).concat(half(points.reverse()));
}

// Source geometry is Z-up. SVG looks down +Z toward the origin with Y
// pointing down the screen. Keep world translation out of the local outline.
export function planProjection(item: SceneInstance | SceneObject, pose?: BodyPose) {
  const [x,y] = pose?.base ?? item.translation_m;
  const [sx,sy,sz] = item.scale ?? [1,1,1];
  const rotation = pose
    ? new Matrix4().makeRotationFromQuaternion(new Quaternion(pose.base[4],pose.base[5],pose.base[6],pose.base[3]))
    : new Matrix4().makeRotationFromEuler(new Euler(item.roll_rad ?? 0,item.pitch_rad ?? 0,item.yaw_rad,'ZYX'));
  const m = rotation.elements;
  const project = (u: number, v: number, w: number): Point => [
    m[0]*sx*u + m[4]*sy*v + m[8]*sz*w,
    -m[1]*sx*u - m[5]*sy*v - m[9]*sz*w,
  ];
  // The robot symbol is already drawn in SVG coordinates. Project its
  // footprint and retain a visible chassis when viewed edge-on.
  const axis = [m[0]*sx, -m[1]*sx, -m[4]*sy, m[5]*sy, 0, 0];
  const shape = 'geometry' in item ? item.geometry : undefined;
  let polygon: Point[] | undefined;
  let radius: number;
  if (shape?.kind === 'sphere') {
    radius = shape.radius_m * sx;
  } else {
    if (shape?.kind === 'cylinder') {
      polygon = outline(signs.flatMap(sign => ring.map(([u,v]) =>
        project(u * shape.radius_m, v * shape.radius_m, sign * shape.height_m / 2))));
    } else {
      const [width,depth,height] = shape?.size_m ?? [.5,.5,.32];
      polygon = outline(signs.flatMap(a => signs.flatMap(b => signs.map(c =>
        project(a * width / 2, b * depth / 2, c * height / 2)))));
    }
    radius = Math.max(...polygon.map(([u,v]) => Math.hypot(u,v)));
    if (!shape) radius = Math.max(radius, .42*sx);
  }
  return {item, pose, x, y:-y, polygon, radius, axis, scale:sx};
}

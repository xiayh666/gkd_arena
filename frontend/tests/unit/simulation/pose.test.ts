import {expect, test} from 'vitest';
import {Group, Quaternion, Vector3} from 'three';
import {bindPose} from '@/simulation/pose';

function part(parent:Group, name:string) {
  const node = new Group();
  node.name = name;
  parent.add(node);
  return node;
}

function snapshot(...nodes:Group[]) {
  return nodes.map(node => ({
    position:node.position.toArray(), quaternion:node.quaternion.toArray(), scale:node.scale.toArray(),
  }));
}

function expectVector(actual:Vector3, x:number, y:number, z:number) {
  expect(actual.x).toBeCloseTo(x, 10);
  expect(actual.y).toBeCloseTo(y, 10);
  expect(actual.z).toBeCloseTo(z, 10);
}

const half = Math.SQRT1_2;

test('a tilted box uses the live world pose and returns to its authored orientation and nonuniform scale', () => {
  const box = new Group();
  box.position.set(-2,3,0.2);
  box.rotation.set(-0.3,0.4,0.7,'ZYX');
  box.scale.set(0.5,2,4);
  const before = snapshot(box);
  const binding = bindPose(box);
  binding.apply({id:'box', base:[5,-2,1, half,0,half,0]});
  expectVector(box.position, 5,-2,1);
  expectVector(new Vector3(1,0,0).applyQuaternion(box.quaternion), 0,0,-1);
  expectVector(box.scale, 0.5,2,4);
  binding.reset();
  expect(snapshot(box)).toEqual(before);
  expect(box.rotation.order).toBe('ZYX');
});

test('the detached head stays at its world pose on a rotated scaled chassis and resets with the joints', () => {
  const robot = new Group();
  const model = part(robot,'model');
  const head = part(model,'detached_head');
  const wheel = part(model,'wheel_fl');
  const shoulder = part(model,'arm_left_shoulder');
  robot.position.set(1,2,3);
  robot.rotation.set(0.2,0.4,-0.25,'ZYX');
  robot.scale.setScalar(2);
  head.position.set(0,0,0.75);
  head.rotation.z = 0.3;
  wheel.rotation.x = 0.1;
  shoulder.rotation.x = -0.25;
  const before = snapshot(robot,head,wheel,shoulder);
  const binding = bindPose(robot);
  expect(binding.model).toBe(model);
  binding.apply({
    id:'heavy', base:[10,-3,2, half,0,0,half], head:[8,-1,3, 1,0,0,0],
    q:[Math.PI/2,0,0,0,0,Math.PI/4,0,0,0,0,0,0],
  });
  expectVector(head.position, 1,1,0.5);
  expectVector(head.getWorldPosition(new Vector3()), 8,-1,3);
  const facing = new Vector3(1,0,0).applyQuaternion(head.getWorldQuaternion(new Quaternion()));
  expectVector(facing, 1,0,0);
  expect(wheel.rotation.x).toBeCloseTo(Math.PI/2);
  expect(shoulder.rotation.x).toBeCloseTo(-Math.PI/4);
  binding.reset();
  expect(snapshot(robot,head,wheel,shoulder)).toEqual(before);
});

test('scaled infantry links remove the unscaled rest offset once, without accumulating frame changes', () => {
  const robot = new Group();
  const model = part(robot,'model');
  const yaw = part(model,'yaw');
  const motor = part(model,'pitch_motor_aux');
  const other = part(model,'pitch');
  robot.scale.setScalar(2);
  yaw.position.set(0.5,0,0);
  yaw.rotation.x = 0.2;
  motor.scale.setScalar(0.8);
  other.position.set(-0.3,0.4,0.5);
  const before = snapshot(robot,yaw,motor,other);
  const binding = bindPose(robot);
  // A +90° chassis yaw and +90° relative joint yaw give +180° in world space.
  const pose = {
    id:'infantry', base:[2,3,4, half,0,0,half],
    links:[{name:'gimbal_yaw', pose:[2,5,4.5, 0,0,0,1], rest:[0.5,0,0, 1,0,0,0]}],
  };
  binding.apply(pose);
  expectVector(yaw.position, 1,-0.5,0.25);
  expectVector(yaw.localToWorld(new Vector3(0.5,0,0)), 2,5,4.5);
  expectVector(new Vector3(1,0,0).applyQuaternion(yaw.quaternion), 0,1,0);
  expect(snapshot(motor)).toEqual(snapshot(yaw));
  expect(snapshot(other)[0]).toEqual(before[3]);
  const first = snapshot(robot,yaw,motor,other);
  binding.apply(pose);
  expect(snapshot(robot,yaw,motor,other)).toEqual(first);
  binding.reset();
  expect(snapshot(robot,yaw,motor,other)).toEqual(before);
});

import {expect, test} from 'vitest';
import {Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, Texture} from 'three';
import {PartFaults} from '@/scene/part-faults';

function robot(id:string) {
  const group = new Group();
  group.userData.instanceId = id;
  const wheel = new Mesh(undefined, new MeshStandardMaterial({
    color:'#384356', emissive:'#122344', emissiveIntensity:.3, map:new Texture(),
  }));
  wheel.name = 'wheel';
  const hub = new Mesh(undefined, [new MeshLambertMaterial(), new MeshBasicMaterial()]);
  hub.name = 'hub';
  const door = new Mesh(undefined, new MeshStandardMaterial());
  door.name = 'door';
  group.add(new Group().add(wheel, hub, door));
  return {group, wheel, hub, door};
}

const drive = {robot:'one', motor:'drive', meshes:['wheel', 'hub']};

test('tints only the mapped meshes on the affected instance and restores their original materials', () => {
  const first = robot('one'), second = robot('two');
  const faults = new PartFaults(new Map([['one', first.group], ['two', second.group]]));
  const material = first.wheel.material;
  const original = material.clone();
  const hubColors = first.hub.material.map(m => m.color.clone());
  expect(faults.set([drive])).toBe(true);
  expect(faults.set([{...drive}])).toBe(false);
  expect(material.color.getHexString()).toBe('e63238');
  expect(material.emissive.r).toBeGreaterThan(material.emissive.g);
  expect(material.map).toBe(original.map);
  for (const m of first.hub.material) expect(m.color).toEqual(material.color);
  expect(first.door.material.color.getHexString()).toBe('ffffff');
  expect(second.wheel.material.color).toEqual(original.color);
  expect(faults.motorAt('one','hub')).toBe('drive');
  expect(faults.motorAt('two','hub')).toBeUndefined();
  expect(faults.motorAt('one','door')).toBeUndefined();

  faults.set([]);
  expect(faults.motorAt('one','wheel')).toBeUndefined();
  expect(first.wheel.material).toBe(material);
  expect(material.color).toEqual(original.color);
  expect(material.emissive).toEqual(original.emissive);
  expect(material.emissiveIntensity).toBe(original.emissiveIntensity);
  expect(first.hub.material.map(m => m.color)).toEqual(hubColors);
});

test('applies current faults to late arrivals and clears stale highlights when replacing a model', () => {
  const objects = new Map<string, Group>();
  const faults = new PartFaults(objects);
  faults.set([drive]);
  const first = robot('one');
  objects.set('one', first.group);
  faults.apply(first.group);
  expect(first.wheel.material.color.getHexString()).toBe('e63238');
  faults.clear(first.group);
  expect(first.wheel.material.color.getHexString()).toBe('384356');

  const next = robot('one');
  objects.set('one', next.group);
  faults.set([{robot:'one', motor:'latch', meshes:['door']}, {...drive, meshes:[]}]);
  faults.apply(next.group);
  expect(next.door.material.color.getHexString()).toBe('e63238');
  expect(next.wheel.material.color.getHexString()).toBe('384356');
  expect(faults.motorAt('one','wheel')).toBeUndefined();
  faults.set([]);
  expect(next.door.material.color.getHexString()).toBe('ffffff');
});

test('an overlapping mesh stays red until its last mapped fault clears', () => {
  const {group, wheel} = robot('one');
  const faults = new PartFaults(new Map([['one',group]]));
  const steering = {...drive, motor:'steer', meshes:['wheel']};
  faults.set([drive,steering]);
  expect(faults.motorAt('one','wheel')).toBe('drive');
  faults.set([steering]);
  expect(faults.motorAt('one','wheel')).toBe('steer');
  expect(wheel.material.color.getHexString()).toBe('e63238');
  faults.set([{...drive, meshes:['unknown']}]);
  expect(wheel.material.color.getHexString()).toBe('384356');
  expect(faults.motorAt('one','wheel')).toBeUndefined();
});

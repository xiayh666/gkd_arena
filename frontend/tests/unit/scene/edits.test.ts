import {expect, test} from 'vitest';
import type {SceneDraft, SceneTransform, Workspace} from '@/api';
import {run} from '@/core/tasks';
import {applyEdit, type EditResult, type SceneEdit} from '@/scene/edits';

const templates: Workspace['templates'] = [
  {key:'base', definition_id:'bot', version:'1', model_revision:'a', programs:['control', 'vision']},
  {key:'dual', definition_id:'bot', version:'1', model_revision:'b', programs:['control']},
  {key:'other', definition_id:'bot', version:'2', programs:[]},
  {key:'old', definition_id:'bot', version:'1', is_current:false, programs:[]},
];
const draft: SceneDraft = {id:'arena',
  robots:[{id:'box-1', template:'base', model_revision:'a', translation_m:[1, 2, 3], yaw_rad:1, programs:null}],
  objects:[{id:'robot-1', geometry:{kind:'box', size_m:[1, 1, 1]}, translation_m:[0, 0, 0.5],
    yaw_rad:0, color:'#ffffff', mass_kg:null}],
};
const initial: EditResult = {draft, clipboard:null};
const edit = (action:SceneEdit, before = initial) => run(applyEdit(before.draft, templates, before.clipboard, action));

test('robots and objects allocate IDs together, pin the model revision and rest on the ground', async () => {
  const robot = await edit({type:'addRobot', key:'base'});
  expect(robot.selection).toBe('robot-2');
  expect(robot.draft.robots[1]).toMatchObject({id:'robot-2', template:'base', model_revision:'a', programs:null});
  const box = await edit({type:'addObject', geometry:{kind:'box', size_m:[2, 4, 6]}}, robot);
  expect(box.selection).toBe('box-2');
  expect(box.draft.objects?.[1]).toMatchObject({translation_m:[0, 0, 3], mass_kg:null});
  const sphere = await edit({type:'addObject', geometry:{kind:'sphere', radius_m:2}});
  const cylinder = await edit({type:'addObject', geometry:{kind:'cylinder', radius_m:2, height_m:1}});
  expect(sphere.draft.objects?.[1].translation_m[2]).toBe(2);
  expect(cylinder.draft.objects?.[1].translation_m[2]).toBe(.5);
  expect(draft.robots).toHaveLength(1);
  expect(draft.objects).toHaveLength(1);
});

test('copy captures an isolated snapshot, survives duplication and remains reusable', async () => {
  const copied = await edit({type:'copy', id:'box-1'});
  expect(copied.draft).toBe(draft);
  expect(copied.clipboard?.item.translation_m).not.toBe(draft.robots[0].translation_m);
  const moved = await edit({type:'reset', id:'box-1', part:'position'}, copied);
  const duplicate = await edit({type:'duplicate', id:'box-1'}, moved);
  const once = await edit({type:'paste'}, duplicate);
  const twice = await edit({type:'paste'}, once);
  expect(twice.selection).toBe('box-1-3');
  expect(twice.draft.robots.map(r => r.translation_m)).toEqual([[0,0,0], [0,0,0], [1,2,3], [1,2,3]]);
  expect(twice.draft.robots[3].translation_m).not.toBe(once.draft.robots[2].translation_m);
  expect(twice.clipboard).toBe(copied.clipboard);
});

test('a cut can reuse its old ID once, but undoing the cut prevents a collision on paste', async () => {
  const cut = await edit({type:'cut', id:'robot-1'});
  expect(cut.draft.objects).toEqual([]);
  expect(cut.selection).toBeNull();
  const paste = await edit({type:'paste'}, cut);
  expect(paste.selection).toBe('robot-1');
  expect(paste.clipboard).toBeNull();
  await expect(edit({type:'paste'}, paste)).rejects.toMatchObject({_tag:'EditIssue'});
  const afterUndo = await edit({type:'paste'}, {...cut, draft});
  expect(afterUndo.selection).toBe('robot-1-1');
  expect(afterUndo.draft.objects).toHaveLength(2);
  expect(afterUndo.clipboard).toBeNull();
});

test('rename and duplicate keep IDs unique across kinds and under the length limit', async () => {
  for (const name of ['robot-1', '@scene', ' ', 'z'.repeat(65)])
    await expect(edit({type:'rename', id:'box-1', name})).rejects.toMatchObject({_tag:'EditIssue'});
  const name = 'z'.repeat(64);
  const renamed = await edit({type:'rename', id:'box-1', name:' ' + name + ' '});
  expect(renamed.selection).toBe(name);
  const copy = await edit({type:'duplicate', id:name}, renamed);
  expect(copy.selection).toBe('z'.repeat(62) + '-1');
  await expect(edit({type:'remove', id:'box-1'}, renamed)).rejects.toThrow('已不存在');
});

test('axis edits compose against the latest pose and geometry; reset can preserve rotation', async () => {
  const x = await edit({type:'coordinate', id:'robot-1', axis:0, value:3});
  const y = await edit({type:'coordinate', id:'robot-1', axis:1, value:5}, x);
  const width = await edit({type:'dimension', id:'robot-1', axis:0, value:7}, y);
  const height = await edit({type:'dimension', id:'robot-1', axis:2, value:2}, width);
  expect(height.draft.objects?.[0]).toMatchObject({geometry:{size_m:[7, 1, 2]}, translation_m:[3, 5, .5]});
  const reset = await edit({type:'reset', id:'box-1', part:'position'});
  expect(reset.draft.robots[0]).toMatchObject({translation_m:[0,0,0], yaw_rad:1});
  await expect(edit({type:'dimension', id:'robot-1', axis:'radius', value:3})).rejects.toMatchObject({_tag:'EditIssue'});
});

test('independent angle edits, scale handles and PROTO changes compose without moving the robot', async () => {
  const id = draft.robots[0].id;
  const roll = await edit({type:'pose', id, value:{roll_rad:-Math.PI/6}});
  const pitch = await edit({type:'pose', id, value:{pitch_rad:Math.PI/4}}, roll);
  const scaled = await edit({type:'pose', id, value:{scale:[2,2,2]}}, pitch);
  const switched = await edit({type:'variant', id, key:'dual'}, scaled);
  expect(switched.draft.robots[0]).toStrictEqual({...draft.robots[0],
    template:'dual', model_revision:'b', roll_rad:-Math.PI/6, pitch_rad:Math.PI/4, scale:[2,2,2]});
  expect(roll.draft.robots[0]).not.toHaveProperty('pitch_rad');
  expect(pitch.draft.robots[0]).not.toHaveProperty('scale');
  expect(switched.draft.objects).toBe(draft.objects);
});

test('reset only clears the requested components and restores legacy field omission', async () => {
  const robot = draft.robots[0];
  const id = robot.id;
  const angles = {roll_rad:0.1, pitch_rad:0.2};
  const scale:NonNullable<SceneTransform['scale']> = [3,3,3];
  const input = await edit({type:'pose', id, value:{...angles, scale}});
  const reset = async (part:'position'|'rotation'|'scale'|'both'|'all') =>
    (await edit({type:'reset', id, part}, input)).draft.robots[0];
  const origin = {translation_m:[0,0,0]};
  expect(await reset('position')).toStrictEqual({...robot, ...angles, scale, ...origin});
  expect(await reset('rotation')).toStrictEqual({...robot, yaw_rad:0, scale});
  expect(await reset('scale')).toStrictEqual({...robot, ...angles});
  expect(await reset('both')).toStrictEqual({...robot, ...origin, yaw_rad:0, scale});
  expect(await reset('all')).toStrictEqual({...robot, ...origin, yaw_rad:0});
  const zero = await edit({type:'pose', id, value:{roll_rad:-0, pitch_rad:0, scale:[1,1,1]}}, input);
  expect(zero.draft).toStrictEqual(draft);
  const uniform = await edit({type:'scale', id, axis:2, value:1}, input);
  expect(uniform.draft.robots[0]).toStrictEqual({...robot, ...angles});
});

test('scale fields link the correct axes without rewriting geometry or mass', async () => {
  const scale = (id:string, axis:number, value:number, before = initial) =>
    edit({type:'scale', id, axis, value}, before);
  const robot = await scale(draft.robots[0].id, 1, 0.01);
  expect(robot.draft.robots[0].scale).toEqual([0.01,0.01,0.01]);
  const id = draft.objects![0].id;
  const weighted = await edit({type:'object', id, value:{mass_kg:3}});
  const box = await scale(id, 2, 100, await scale(id, 0, 0.5, weighted));
  expect(box.draft.objects![0]).toStrictEqual({...draft.objects![0], mass_kg:3, scale:[0.5,1,100]});
  const sphere = await edit({type:'addObject', geometry:{kind:'sphere',radius_m:0.25}});
  const enlarged = await scale(sphere.selection!, 0, 2, sphere);
  expect(enlarged.draft.objects![1].scale).toEqual([2,2,2]);
  const cylinder = await edit({type:'addObject', geometry:{kind:'cylinder',radius_m:0.5,height_m:1}});
  const taller = await scale(cylinder.selection!, 2, 4, cylinder);
  const wider = await scale(cylinder.selection!, 1, 1.5, taller);
  expect(wider.draft.objects![1].scale).toEqual([1.5,1.5,4]);
  expect((await scale(cylinder.selection!, 0, 2, wider)).draft.objects![1].scale).toEqual([2,2,4]);
  for (const item of [sphere, cylinder]) {
    await expect(edit({type:'pose', id:item.selection!, value:{scale:[1,2,1]}}, item))
      .rejects.toMatchObject({_tag:'EditIssue'});
  }
});

test('copy, paste and duplicate retain distinct transform snapshots after the source is reset', async () => {
  const id = draft.objects![0].id;
  const adjusted = await edit({type:'pose', id, value:{
    roll_rad:0.1, pitch_rad:-0.2, yaw_rad:0.3, scale:[1,2,3], translation_m:[1,2,4],
  }});
  const source = adjusted.draft.objects![0];
  const copied = await edit({type:'copy', id}, adjusted);
  const duplicated = await edit({type:'duplicate', id}, copied);
  const reset = await edit({type:'reset', id, part:'all'}, duplicated);
  const pasted = await edit({type:'paste'}, reset);
  const [original, duplicate, paste] = pasted.draft.objects!;
  expect(original).not.toHaveProperty('scale');
  expect(duplicate).toStrictEqual({...source, id:id+'-1'});
  expect(paste).toStrictEqual({...source, id:id+'-2'});
  expect(duplicate.scale).not.toBe(source.scale);
  expect(paste.scale).not.toBe(copied.clipboard!.item.scale);
  expect(paste.translation_m).not.toBe(duplicate.translation_m);
  const changed = await edit({type:'scale', id:paste.id, axis:0, value:6}, pasted);
  expect(changed.draft.objects![1].scale).toEqual([1,2,3]);
  expect(changed.draft.objects![2].scale).toEqual([6,2,3]);
});

test('invalid scale, coordinate and rotation updates fail before replacing the draft', async () => {
  const id = draft.robots[0].id;
  const invalid:Partial<SceneTransform>[] = [
    {roll_rad:NaN}, {pitch_rad:Infinity}, {yaw_rad:-Infinity}, {translation_m:[1,Infinity,3]},
    {scale:[1,2,1]}, {scale:[0,0,0]}, {scale:[NaN,NaN,NaN]},
  ];
  for (const value of invalid)
    await expect(edit({type:'pose', id, value})).rejects.toMatchObject({_tag:'EditIssue'});
  for (const value of [0, -1, 0.009, 100.01, NaN, Infinity])
    await expect(edit({type:'scale', id, axis:1, value})).rejects.toMatchObject({_tag:'EditIssue'});
  for (const type of ['coordinate','scale'] as const)
    await expect(edit({type, id, axis:3, value:1})).rejects.toMatchObject({_tag:'EditIssue'});
  expect(draft.robots[0]).toMatchObject({translation_m:[1,2,3], yaw_rad:1});
  expect(draft.robots[0]).not.toHaveProperty('scale');
});

test('switching PROTO clears overrides, pins the chosen revision and rejects stale or foreign variants', async () => {
  const manual = await edit({type:'programs', id:'box-1', all:false});
  const switched = await edit({type:'variant', id:'box-1', key:'dual'}, manual);
  expect(switched.draft.robots[0]).toMatchObject({template:'dual', model_revision:'b', programs:null});
  await expect(edit({type:'variant', id:'box-1', key:'other'})).rejects.toThrow('同一机器人版本');
  await expect(edit({type:'template', id:'box-1', key:'old'})).rejects.toMatchObject({_tag:'EditIssue'});
  await expect(edit({type:'addRobot', key:'old'})).rejects.toMatchObject({_tag:'EditIssue'});
  const changed = await edit({type:'template', id:'box-1', key:'other'});
  expect(changed.draft.robots[0]).toMatchObject({template:'other', model_revision:null});
});

test('program toggles compose while explicit checkbox updates are idempotent', async () => {
  const first = await edit({type:'program', id:'box-1', program:'control'});
  const none = await edit({type:'program', id:'box-1', program:'vision'}, first);
  expect(none.draft.robots[0].programs).toEqual([]);
  const enable: SceneEdit = {type:'program', id:'box-1', program:'control', enabled:true};
  const twice = await edit(enable, await edit(enable, none));
  expect(twice.draft.robots[0].programs).toEqual(['control']);
  const all = await edit({type:'programs', id:'box-1', all:true}, twice);
  expect(all.draft.robots[0].programs).toBeNull();
  await expect(edit({type:'program', id:'box-1', program:'unknown'})).rejects.toThrow('程序已不存在');
});

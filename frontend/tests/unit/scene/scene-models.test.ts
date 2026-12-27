import {expect,test} from 'vitest';
import {sceneModels} from '@/scene/scene-models';
import type {Catalog,Status,VisualModel} from '@/api';
import {sceneObjects} from '@/scene/scene-objects';
import {driveScene, registeredDriveScene} from '../../fixtures/simulation';
// 同名不同版本不能误用模型，场景模板必须匹配固定版本。
test('resolves only the exact pinned robot visual',()=>{
 const visual={url:'/infantry.glb'} as VisualModel;
 const catalog={robots:[{definition_id:'infantry',version:'1.0.2',visual}]} as Catalog;
 expect(sceneModels([{key:'vehicle',definition_id:'infantry',version:'1.0.2',programs:[]}],catalog)).toEqual({vehicle:visual});
 expect(sceneModels([{key:'vehicle',definition_id:'infantry',version:'1.0.1',programs:[]}],catalog)).toEqual({});
});

// PROTO内容变化时，即使版本号一致也不能展示旧缓存。
test('rejects a cached visual belonging to another PROTO revision',()=>{
 const visual={url:'/model.glb',model_revision:'old'} as VisualModel;
 const catalog={robots:[{definition_id:'infantry',version:'1.0.3',visual}]} as Catalog;
 expect(sceneModels([{key:'robot',definition_id:'infantry',version:'1.0.3',model_revision:'new',programs:[]}],catalog)).toEqual({});
});

// 同版本不同变体必须使用各自固定快照的预览，不能回落到默认机器人模型。
test('uses the selected variant snapshot rather than the default visual',()=>{
 const red={url:'/red.glb',model_revision:'red'} as VisualModel;
 const black={url:'/black.glb',model_revision:'black'} as VisualModel;
 const catalog={robots:[{definition_id:'infantry',version:'1.0.3',visual:black}]} as Catalog;
 expect(sceneModels([{key:'infantry@red@r1',definition_id:'infantry',version:'1.0.3',model_revision:'red',visual:red,programs:[]}],catalog)).toEqual({'infantry@red@r1':red});
 expect(sceneModels([{key:'infantry@red@r1',definition_id:'infantry',version:'1.0.3',model_revision:'red',visual:black,programs:[]}],catalog)).toEqual({});
});

test('drive copies can share geometry without sharing the bound motor or preview identity', () => {
  const {editor, catalog} = driveScene();
  const [base, copy] = editor.workspace.templates;
  const visuals = sceneModels(editor.workspace.templates, catalog);
  expect(visuals[copy.key].url).toBe(visuals[base.key].url);
  expect(visuals[copy.key].model_revision).toBe(copy.model_revision);
  expect(visuals[copy.key].model_revision).not.toBe(visuals[base.key].model_revision);
  const live:Status['scene'] = {id:editor.draft.id, phase:'running', physics_running:true,
    competition_enabled:false, robots:editor.draft.robots.map(r => ({
      instance_id:r.id, definition_id:'heavy', phase:'running', environment_running:true, devices_ready:true, programs:[],
    }))};
  const graph = (applied:boolean) => sceneObjects({...editor, catalog, live, applied, dirty:false});
  const [original, replica] = graph(false).robots;
  expect(original.definition?.motors[0].drive?.control_mode).toBe('mit');
  expect(replica.definition?.motors[0].drive?.control_mode).toBe('position_force');
  expect(replica.definition?.instance_id).toBe('copy');
  expect(replica.parts.arm).toEqual(['arm']);
  expect(replica.endpoint).toBeUndefined();
  const entry = {...catalog.robots[0], instance_id:'copy'};
  catalog.robots.push(entry);
  expect(graph(true).robots[1].endpoint).toBeUndefined();
  entry.visual = copy.visual;
  entry.motors = copy.motors!;
  expect(graph(true).robots[1].endpoint).toBe(entry);
  expect(graph(true).robots[0].endpoint).toBe(catalog.robots[0]);
});

test('the catalog fallback finds the requested preview among multiple instances of one version', () => {
  const {editor, catalog} = driveScene();
  const copy = editor.workspace.templates[1];
  catalog.robots.push({...catalog.robots[0], instance_id:'copy', visual:copy.visual});
  expect(sceneModels([{...copy, visual:undefined}], catalog)[copy.key]).toBe(copy.visual);
});

test('a new instance finds the registered base geometry among multiple entries without inheriting their endpoint', () => {
  const {editor, catalog} = registeredDriveScene();
  const copy = editor.workspace.templates[1];
  catalog.robots.push({...catalog.robots[0], instance_id:'other'});
  const live:Status['scene'] = {id:editor.draft.id, phase:'configured', physics_running:false,
    competition_enabled:false, robots:[]};
  const graph = sceneObjects({...editor, catalog, live, applied:false, dirty:false});
  const replica = graph.robots[1];
  expect(replica.endpoint).toBeUndefined();
  expect(replica.definition?.visual?.model_revision).toBe(copy.model_revision);
  expect(replica.definition?.motors[0].drive?.control_mode).toBe('position_force');
  expect(replica.parts.arm).toEqual(['arm']);
});

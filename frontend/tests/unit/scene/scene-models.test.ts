import {expect,test} from 'vitest';
import {sceneModels} from '@/scene/scene-models';
import type {Catalog,VisualModel} from '@/api';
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

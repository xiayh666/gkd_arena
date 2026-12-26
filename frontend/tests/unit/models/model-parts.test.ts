import {test,expect} from 'vitest';
import {includedParts} from '@/models/model-parts';
import type {Definition,RobotVariantSpec} from '@/api';
const definition={visual:{nodes:['wheel_fl','chassis'],part_meshes:{wheel_fl:['WHEEL_0'],chassis:['BODY_0','BODY_1']}},motors:[{name:'drive',joint:'wheel_fl'}]} as unknown as Definition;
// 旧PROTO使用现有标注，显式多选和显式清空不能回落为默认部件。
test('preserves explicit multiple or empty part selections',()=>{
 const spec={name:'custom',colors:{},motors:{}} as RobotVariantSpec;
 expect(includedParts('motor:drive',definition,spec)).toEqual(['WHEEL_0']);
 expect(includedParts('appearance:chassis',definition,spec)).toEqual(['BODY_0','BODY_1']);
 spec.parts={'motor:drive':['wheel_fl','chassis']};
 expect(includedParts('motor:drive',definition,spec)).toEqual(['wheel_fl','chassis']);
 spec.parts['motor:drive']=[];
 expect(includedParts('motor:drive',definition,spec)).toEqual([]);
});

test('binds imported arm motors to their named joint meshes',()=>{
 const robot={...definition,motors:[{name:'arm_left_elbow_motor',joint:'arm_left_elbow'}],visual:{...definition.visual,part_meshes:{arm_left_elbow:['arm_left_elbow_visual']}}} as unknown as Definition;
 expect(includedParts('motor:arm_left_elbow_motor',robot,null)).toEqual(['arm_left_elbow_visual']);
});

test('head label selects only the detached meshes and respects overrides',()=>{
 const head={...definition,visual:{...definition.visual!,part_meshes:{detached_head:['cone','camera'],chassis:['frame']}}};
 const id='component:detached_head';
 expect(includedParts(id,head,null)).toEqual(['cone','camera']);
 expect(includedParts(id,definition,null)).toEqual([]);
 expect(includedParts(id,head,{parts:{[id]:[]}} as unknown as RobotVariantSpec)).toEqual([]);
});

test('prefers PROTO endpoint geometry over part naming and respects manual overrides',()=>{
 const robot={...definition,visual:{...definition.visual!,joint_meshes:{wheel_fl:['LINK_A'],idler:['LINK_B']}}};
 expect(includedParts('motor:drive',robot,null)).toEqual(['LINK_A']);
 expect(includedParts('bearing:idler',robot,null)).toEqual(['LINK_B']);
 expect(includedParts('motor:drive',robot,{name:'x',colors:{},motors:{},parts:{'motor:drive':[]}} as RobotVariantSpec)).toEqual([]);
});

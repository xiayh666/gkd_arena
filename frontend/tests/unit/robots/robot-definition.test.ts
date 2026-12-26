import {expect,test} from 'vitest';
import {MeshStandardMaterial} from 'three';
import type {Definition,RobotVariantSpec} from '@/api';
import {resolveRobot,robotKey} from '@/robots/robot-definition';
import {displayMaterial} from '@/robots/robot-materials';

const carrier:Definition={
 definition_id:'carrier',version:'2',instance_id:'cargo-17',motors:[],imus:[],remotes:[],programs:[],can_buses:[],serial_ports:[],
 visual:{url:'/carrier.glb',poster:'',up_axis:'Z',triangles:1,source_kind:'webots_proto',
  nodes:['platform','basket'],components:{basket:{name:'货篮',kind:'assembly'}},part_names:{platform:'车架'}},
};
const loaded={groups:{platform:['base'],basket:['rim','floor']},colors:{rim:'#a51d2d',floor:'#17191d'}};
test('a new robot needs only metadata for appearance, labels and selection',()=>{
 const r=resolveRobot(carrier,null,loaded);
 expect(r.key).toBe('carrier:2');
 expect(robotKey({...carrier,version:null})).toBe('carrier:unversioned');
 expect(r.appearance.map(a=>a.name)).toEqual(['车架','货篮']);
 expect(r.components.map(c=>c.id)).toEqual(['component:basket']);
 expect(r.meshes('component:basket')).toEqual(['rim','floor']);
 expect(r.colors('appearance:basket')).toEqual(['#a51d2d','#17191d']);
 expect(r.controls.realTeaching).toBe(false);
 expect(carrier.visual?.part_meshes).toBeUndefined();
});
test('overrides preserve empty associations and mesh colors take priority',()=>{
 const spec:RobotVariantSpec={name:'paint',motors:{},parts:{'component:basket':[]},colors:{basket:'#000000'},mesh_colors:{rim:'#ffffff'}};
 const r=resolveRobot(carrier,spec,loaded);
 expect(r.meshes('component:basket')).toEqual([]);
 expect(r.colors('appearance:basket')).toEqual(['#ffffff','#000000']);
});
test('controller layout is independent of robot name and does not grant real teaching',()=>{
 const renamed=resolveRobot({...carrier,operator_profile:'dual_arm'});
 expect(renamed.controls).toMatchObject({profile:'dual_arm',yawEnabled:false,realTeaching:false});
 expect(resolveRobot({...carrier,definition_id:'heavy',operator_profile:'chassis_gimbal'}).controls.profile).toBe('chassis_gimbal');
});
test('Infantry, Heavy and a new robot restore the same Webots swatch without changing cached materials',()=>{
 const source=new MeshStandardMaterial();
 source.color.setRGB(23/255,25/255,29/255);
 const original=source.color.clone();
 for(const definition_id of ['infantry','heavy','carrier']){
  const r=resolveRobot({...carrier,definition_id});
  const material=displayMaterial(source,r.definition.visual!);
  expect(material.color.getHexString()).toEqual('17191d');
  expect(material).not.toBe(source);
  material.dispose();
 }
 expect(source.color).toEqual(original);
 expect(displayMaterial(source,{color_encoding:'linear'}).color).toEqual(original);
 source.dispose();
});

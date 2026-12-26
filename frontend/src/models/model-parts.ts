import type {Definition,RobotVariantSpec} from '../api';
export function includedParts(id:string|null,definition:Definition,spec:RobotVariantSpec|null):string[]{
 if(!id)return [];
 const stored=spec?.parts?.[id];
 if(stored)return stored;
 if(id.startsWith('bearing:'))return definition.visual?.joint_meshes?.[id.slice(8)]??definition.visual?.part_meshes?.[id.slice(8)]??[];
 if(id.startsWith('component:')&&!spec?.entries?.[id]?.motor)return definition.visual?.part_meshes?.[id.slice(10)]||[];
 if(id.startsWith('camera:')||id.startsWith('video:'))return definition.visual?.part_meshes?.[id.slice(id.indexOf(':')+1)]||[];
 if(id.startsWith('appearance:'))return definition.visual?.part_meshes?.[id.slice(11)]||[];
 const joint=spec?.entries?.[id]?.motor?.joint??definition.motors.find(m=>'motor:'+m.name===id)?.joint;
 if(joint&&definition.visual?.joint_meshes?.[joint])return definition.visual.joint_meshes[joint];
 // Imported robots name their articulated mesh parts after their joints.
 if(joint&&definition.visual?.part_meshes?.[joint])return definition.visual.part_meshes[joint];
 const node=joint?.startsWith('wheel_')?joint:joint==='gimbal_yaw'?'yaw':joint==='gimbal_fold'?'pitch_motor_aux':joint==='gimbal_pitch'?'pitch_motor':null;
 return node ? definition.visual?.part_meshes?.[node]||[] : [];
}

export function otherPartOwners(node:string,current:string|null,entries:{id:string;name:string}[],definition:Definition,spec:RobotVariantSpec|null){
 return entries.filter(entry=>entry.id!==current&&includedParts(entry.id,definition,spec).includes(node));
}

import type {Definition,RobotVariantSpec,VisualModel} from '../api';
import {includedParts} from '../models/model-parts';

export function robotKey(d:Pick<Definition,'definition_id'|'version'>){
 return d.definition_id+':'+(d.version||'unversioned');
}

export const armJoints = ['left', 'right'].flatMap(side =>
 ['base','shoulder','elbow','wrist'].map(joint => 'arm_' + side + '_' + joint)
);

export function supportsTeaching(d:Definition) {
 const controls = operatorControls(d);
 return controls.magnetsEnabled && !controls.yawEnabled && !controls.pitchEnabled &&
   armJoints.every(name => controls.armJointNames.includes(name));
}

// Only the compatibility adapter knows the historical name-based defaults.
export function operatorControls(d:Definition){
 const layout=d.operator_profile??(d.definition_id==='heavy'?'dual_arm':'chassis_gimbal');
 const arms=layout==='dual_arm';
 const joints=d.motors.map(m=>m.joint);
 return {
  profile:layout,
  realTeaching:arms&&d.definition_id==='heavy',
  yawEnabled:!arms||joints.includes('gimbal_yaw'),
  pitchEnabled:!arms||joints.includes('gimbal_pitch'),
  armJointNames:joints,
  magnetsEnabled:arms&&!!d.electromagnets?.length,
 };
}

export const defaultPaint='#17191d';
const partNames:Record<string,string>={
 chassis:'底盘',wheel_fl:'左前轮',wheel_fr:'右前轮',wheel_bl:'左后轮',wheel_br:'右后轮',
};
const armNames:Record<string,string>={base_drive:'臂基座驱动',base:'臂基座',shoulder:'肩',elbow:'肘',wrist:'腕'};

// Old manifests carry node names only. New models can describe any part
// directly in visual.components without registering a robot type in the UI.
const conventional:NonNullable<VisualModel['components']>={
 detached_head:{kind:'assembly',name:'头部',properties:{连接方式:'双臂电磁吸附'}},
 vision_camera:{kind:'camera',name:'相机'},
 dji_video_transmitter:{kind:'video',name:'图传'},
};

export function robotComponents(d:Definition){
 const visual=d.visual;
 if(!visual)return [];
 const nodes=new Set([...visual.nodes,...Object.keys(visual.part_meshes||{})]);
 return Object.entries(visual.components??conventional).filter(([node])=>nodes.has(node))
  .map(([node,entry])=>({...entry,node,id:(entry.kind==='assembly'?'component':entry.kind)+':'+node}));
}

export function partName(part:string){
 const arm=/^arm_(left|right)_(.+)$/.exec(part);
 if(arm&&armNames[arm[2]])return (arm[1]==='left'?'左':'右')+armNames[arm[2]];
 return partNames[part]??part;
}

export interface LoadedParts {groups:Record<string,string[]>;colors:Record<string,string>}
export function resolveRobot(raw:Definition,spec:RobotVariantSpec|null=null,loaded?:LoadedParts){
 const visual=raw.visual;
 const groups={...loaded?.groups,...visual?.part_meshes};
 const definition=visual?{...raw,visual:{...visual,part_meshes:groups}}:raw;
 const components=robotComponents(definition);
 const names=new Map(components.map(c=>[c.node,c.name]));
 const parts=new Set([...visual?.nodes??[],...Object.keys(groups),...Object.keys(spec?.colors??{})]);
 const appearance=Array.from(parts,part=>({
  id:'appearance:'+part,part,name:visual?.part_names?.[part]??names.get(part)??partName(part),
 }));
 const meshes=(id:string|null)=>includedParts(id,definition,spec);
 const colors=(id:string)=>{
  const part=spec?.colors?.[id.slice('appearance:'.length)];
  const values=meshes(id).map(node=>spec?.mesh_colors?.[node]??part??loaded?.colors[node]??defaultPaint);
  return [...new Set(values.length?values:[part??defaultPaint])];
 };
 return {key:robotKey(raw),definition,controls:operatorControls(raw),components,appearance,meshes,colors};
}

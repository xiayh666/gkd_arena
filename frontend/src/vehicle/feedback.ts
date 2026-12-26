import type {Definition,DeviceModel} from '../api';
import {partName,robotKey} from '../robots/robot-definition';
import type {Frame} from './can';
type Motor=Definition['motors'][number];
declare const __ARENA_LEGACY_FEEDBACK__:(Motor&{robot:string})[];

export type Signal={name:string;value:number;unit:string;digits:number};
export type Binding={motor:Motor;label:string;id:number;discriminator?:number;decode:(f:Frame)=>Signal[]};

const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>0;
const scale=(value:number,max:number,range:number)=>(value*2/max-1)*range;
const int16=(v:number)=>(v<<16)>>16;
const word=(f:Frame,i:number)=>parseInt(f.data.slice(i*2,i*2+4),16);
export const byte=(f:Frame,i:number)=>parseInt(f.data.slice(i*2,i*2+2),16);
const value=(name:string,n:number,unit='',digits=0):Signal=>({name,value:n,unit,digits});

export function feedbackDefaults(robot:Definition,m:Motor) {
  return __ARENA_LEGACY_FEEDBACK__.find(item=>
    item.robot===robotKey(robot)&&item.name===m.name&&item.joint===m.joint&&
    item.bus===m.bus&&item.id===m.id&&item.model===m.model)?.feedback;
}

function binding(robot:Definition,m:Motor,model:DeviceModel):Binding|undefined{
  const label=robot.visual?.part_names?.[m.joint]??partName(m.joint);
  const p=model.parameters;
  if(!Number.isInteger(m.id)||m.id<=0||!p)return;
  if(model.protocol==='dji_grouped'){
    const base=p.feedback_base;
    if(typeof base!=='number'||!Number.isInteger(base)||base<0||base+m.id>0x7ff)return;
    return {motor:m,label,id:base+m.id,decode:f=>[
      value('编码器',word(f,0)),value('转速',int16(word(f,2)),'rpm'),
      value('电流原码',int16(word(f,4))),value('温度',byte(f,6),'°C'),
    ]};
  }
  if(model.protocol!=='float_velocity'||m.id>15)return;
  const options=m.feedback??feedbackDefaults(robot,m);
  const address=options?.master_id;
  const position=options?.position_range_rad??p.position_range_rad;
  const velocity=options?.velocity_range_rad_s??p.velocity_range_rad_s;
  const torque=p.torque_range_nm;
  if(address===undefined||!Number.isInteger(address)||address<0||address>0x7ff||
     !positive(position)||!positive(velocity)||!positive(torque))return;
  return {motor:m,label,id:address,discriminator:m.id,decode:f=>[
    value('电机位置',scale(word(f,1),65535,position),'rad',3),
    value('角速度',scale(word(f,3)>>4,4095,velocity),'rad/s',3),
    value('反馈力矩',scale(word(f,4)&4095,4095,torque),'N·m',3),
    value('MOS 温度',byte(f,6),'°C'),value('绕组温度',byte(f,7),'°C'),value('状态码',byte(f,0)>>4),
  ]};
}

export function bindings(robot:Definition|undefined,models:DeviceModel[]){
  if(!robot)return [];
  const list:Binding[]=[];
  for(const m of robot.motors){
    const model=models.find(d=>d.name===m.model);
    if(!model)continue;
    const b=binding(robot,m,model);
    if(b)list.push(b);
  }
  return list.sort((a,b)=>a.motor.bus.localeCompare(b.motor.bus)||a.motor.id-b.motor.id);
}

/** Do not decode commands, mixed addresses, malformed payloads or extended IDs
 * as known feedback, even if their lower bits match a definition. */
export function identify(frame:Frame,list:Binding[]):Binding|undefined{
  if(frame.ext||frame.fd||frame.rtr||frame.err||frame.data.length!==16)return;
  const matches=list.filter(b=>frame.bus===b.motor.bus&&frame.id===b.id&&
    (b.discriminator===undefined||(byte(frame,0)&15)===b.discriminator));
  return matches.length===1?matches[0]:undefined;
}

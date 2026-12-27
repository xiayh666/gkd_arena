import type {Definition,DeviceModel,MotorConfiguration,RobotVariantSpec} from '../api';
import {isDamiao, isDriveOverride, motorDriveFor} from './damiao';

export function invalidMotorProtocol(motor:MotorConfiguration,models:DeviceModel[]){
 const model=models.find(m=>m.name===motor.model);
 const value=motor.protocol_config as Record<string,unknown> | null | undefined;
 if(value && ['drive','servo','control_mode'].some(key=>Object.hasOwn(value,key)))return true;
 if(motor.drive!==undefined && (!isDriveOverride(motor.drive) || (model && !isDamiao(model))))return true;
 if(isDamiao(model))return !motorDriveFor(motor) || !Number.isInteger(motor.id)
   || (value?.master_id!==undefined && (typeof value.master_id!=='number' || !Number.isInteger(value.master_id)
     || value.master_id<0 || value.master_id>=0x7ff))
   || motor.id<1 || motor.id>Number(model?.parameters.max_id ?? 15);
 if(model?.protocol!=='a0_current')return false;
 const speed=value?.speed_rad_per_count,counts=value?.encoder_counts_per_turn??65535;
 return typeof speed!=='number'||!Number.isFinite(speed)||speed<=0||typeof counts!=='number'||!Number.isInteger(counts)||counts<1||counts>65536;
}

export function driveJoints(d:Definition){
 const hinges=d.visual?.hinges??[];
 const passive=new Set(hinges.filter(h=>h.passive).map(h=>h.name));
 return [...new Set([...(d.joints??[]),...d.motors.map(m=>m.joint),
  ...hinges.filter(h=>!h.passive).map(h=>h.name)])].filter(j=>j&&!passive.has(j));
}

export function motorEditorDefinition(d:Definition,spec:RobotVariantSpec|null){
 const added=Object.values(spec?.entries??{}).flatMap(e=>e.motor?[e.motor]:[]);
 return {...d,motors:[...d.motors,...added]};
}

export function suggestJoint(d:Definition,name:string){
 const used=new Set(d.motors.map(m=>m.joint));
 const free=driveJoints(d).filter(j=>!used.has(j));
 const exact=free.find(j=>j===name)??free.find(j=>j===name.replace(/_motor$/,''));
 return exact??(free.length===1?free[0]:'');
}

export function newMotor(d:Definition,models:DeviceModel[]):MotorConfiguration{
 const joint=suggestJoint(d,'');
 const bus=d.can_buses[0]??'';
 const used=new Set(d.motors.filter(m=>m.bus===bus).map(m=>m.id));
 let id=1;
 while(used.has(id))id++;
 const name=joint&&/^[\w-]{1,58}$/.test(joint)?joint+'_motor':'motor_'+crypto.randomUUID().slice(0,8);
 return {name,model:models[0]?.name??'',bus,id,joint,ratio:1,direction:1,encoder_offset_rad:0,
  ...(isDamiao(models[0]) ? {drive:{control_mode:'velocity'}} : {})};
}

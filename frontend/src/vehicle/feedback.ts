import type {Definition,DeviceModel} from '../api';
import {isDamiao,type DamiaoMode} from '../devices/damiao';
import {partName,robotKey} from '../robots/robot-definition';
import type {Frame} from './can';
type Motor=Definition['motors'][number];
declare const __ARENA_LEGACY_FEEDBACK__:(Motor&{robot:string})[];

export type Signal={name:string;value:number;unit:string;digits:number};
type Ranges={position:number;velocity:number;torque:number};
export type Binding={
  motor:Motor;label:string;id:number;discriminator?:number;damiao?:Ranges;groupCommand?:number;
  decode:(f:Frame)=>Signal[];
};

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
    const group=Array.isArray(p.command_ids)?p.command_ids[Math.floor((m.id-1)/4)]:undefined;
    return {motor:m,label,id:base+m.id,groupCommand:typeof group==='number'?group:undefined,decode:f=>[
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
  const damiao=isDamiao(model)?{position,velocity,torque}:undefined;
  return {motor:m,label,id:address,discriminator:m.id,damiao,decode:f=>[
    value('电机位置',scale(word(f,1),65535,position),'rad',3),
    value('角速度',scale(word(f,3)>>4,4095,velocity),'rad/s',3),
    value('反馈力矩',scale(word(f,4)&4095,4095,torque),'N·m',3),
    value('MOS 温度',byte(f,6),'°C'),value(damiao?'线圈温度':'绕组温度',byte(f,7),'°C'),value('状态码',byte(f,0)>>4),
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

const standard=(f:Frame)=>!f.ext&&!f.fd&&!f.rtr&&!f.err&&/^(?:[0-9A-F]{8}|[0-9A-F]{16})$/.test(f.data);

const statusNames:Record<number,string>={
  0:'失能',1:'使能',3:'输出轴校准异常',4:'传感器输出异常',5:'电机编码器校准异常',
  8:'过压',9:'欠压',10:'过流',11:'MOS 过温',12:'线圈过温',13:'通信丢失',14:'过载',
};
export function damiaoStatus(frame:Frame){
  const code=byte(frame,0)>>4;
  return statusNames[code]??'未知状态 0x'+code.toString(16).toUpperCase();
}

function motionMode(f:Frame,id:number):DamiaoMode|undefined{
  const offset=f.id-id;
  if(offset===0)return f.data.length===16?'mit':undefined;
  // Little-endian f32 exponent 0xff identifies NaN and infinity.
  const finite=(i:number)=>(byte(f,i+3)&0x7f)!==0x7f||byte(f,i+2)<0x80;
  if(offset===0x200)return f.data.length===8&&finite(0)?'velocity':undefined;
  if(f.data.length!==16||!finite(0))return;
  if(offset===0x100&&finite(4))return 'position_velocity';
  if(offset===0x300)return 'position_force';
}

export type MotorFrame =
  | {kind:'feedback';link:Binding}
  | {kind:'command';link:Binding;mode:DamiaoMode}
  | {kind:'request'|'candidate';link:Binding};

// DM-J4310 V1.3 register map. The third byte alone is also a valid position
// byte, e.g. 03 00 33 80 ... is disabled feedback at near-zero velocity.
function registerHeader(f:Frame){
  if(byte(f,1)!==0)return false;
  const op=byte(f,2),rid=byte(f,3);
  if(op===0x55)return rid<=10||rid>=21&&rid<=35;
  return op===0x33&&(rid<=37||rid===55||rid===56||rid>=59&&rid<=65||rid===80||rid===81);
}

/** candump has no sender field. Only assign a direction if bus, address,
 * layout and device ID yield one unambiguous candidate.
 * Keep uncorrelated register-shaped frames in the raw log only. A capture
 * can start after a request or lose it, and the exact same bytes can also
 * describe a disabled drive. Never refresh a motion reading or its plot. */
export function motorFrame(f:Frame,list:Binding[]):MotorFrame|undefined{
  if(!list.length||!standard(f))return;
  const id=byte(f,0);
  if(f.id===0x7ff&&registerHeader(f)){
    const targets=list.filter(b=>b.damiao&&b.motor.bus===f.bus&&b.motor.id===id);
    const valid=byte(f,2)===0x33 ? f.data.length===8||f.data.endsWith('00000000') : f.data.length===16;
    if(targets.length===1&&targets[0].id!==0x7ff&&valid)return {kind:'request',link:targets[0]};
    if(targets.length)return;
  }
  let match:MotorFrame|undefined;
  for(const link of list){
    if(link.motor.bus!==f.bus)continue;
    if(f.id===link.groupCommand&&f.data.length===16)return;
    if(f.data.length===16&&link.id===f.id&&(link.discriminator===undefined||link.discriminator===(id&15))){
      if(match)return;
      // A register echo contains the entire little-endian ESC ID. Checking
      // only its low nibble would discard enabled and faulted feedback.
      match=link.damiao&&id===link.motor.id&&registerHeader(f)?{kind:'candidate',link}:{kind:'feedback',link};
    }
    if(!link.damiao||link.motor.id!==(f.id&255)||f.id>=0x400)continue;
    // Damiao's special commands also use the velocity address with eight
    // bytes. Never reinterpret them as a colliding DJI feedback frame.
    if(/^FFFFFFFFFFFFFFF[B-E]$/.test(f.data))return;
    const mode=motionMode(f,link.motor.id);
    if(mode){
      if(match)return;
      match={kind:'command',link,mode};
    }
  }
  return match;
}

// Decode the wire setpoints only. No controller saturation, gearbox ratio or
// estimate of delivered current/torque belongs in a command inspector.
export function commandFields(f:Frame,match:Extract<MotorFrame,{kind:'command'}>):Signal[]{
  const limits=match.link.damiao;
  if(!limits)return [];
  if(match.mode==='mit')return [
    value('目标位置',scale(word(f,0),65535,limits.position),'rad',3),
    value('目标速度',scale(word(f,2)>>4,4095,limits.velocity),'rad/s',3),
    value('指令 Kp',(word(f,3)&4095)*500/4095,'',3),
    value('指令 Kd',(word(f,5)>>4)*5/4095,'',3),
    value('前馈力矩',scale(word(f,6)&4095,4095,limits.torque),'N·m',3),
  ];
  const data=new DataView(Uint8Array.from({length:f.data.length/2},(_,i)=>byte(f,i)).buffer);
  const first=data.getFloat32(0,true);
  if(match.mode==='velocity')return [value('目标速度',first,'rad/s',3)];
  const position=value('目标位置',first,'rad',3);
  if(match.mode==='position_velocity')return [position,value('指令限速',data.getFloat32(4,true),'rad/s',3)];
  return [position,value('指令限速',data.getUint16(4,true)/100,'rad/s',2),
    value('电流上限指令',data.getUint16(6,true)/100,'%',2)];
}

export function identify(frame:Frame,list:Binding[]):Binding|undefined{
  const match=motorFrame(frame,list);
  return match?.kind==='feedback'?match.link:undefined;
}

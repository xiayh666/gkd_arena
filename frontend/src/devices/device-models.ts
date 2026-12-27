import {equals as sameModel} from 'effect/Equal';
import * as Option from 'effect/Option';
import * as S from 'effect/Schema';
import type {DeviceModel} from '../api';
export interface DeviceModelEntry {definition:DeviceModel;revision:string;read_only:boolean}
export interface ProtocolField {key:string;label:string;kind:'integer'|'number'|'can_id'|'can_ids';min:number;max?:number;exclusive_min?:boolean;unit?:string;default?:number}
export interface ProtocolSchema {id:string;name:string;command_mode:string;command_unit:string;fields:ProtocolField[];example:DeviceModel}
export interface ModelUsage {library:string;robot:string;version:string;proto_id:string;proto_name:string;proto_revision:string;is_current_proto:boolean;model_revision:string;component:string;component_name:string;scenes:{project:string;scene:string;instance:string}[]}
export interface ModelHistory {definition:DeviceModel;revision:string;is_current:boolean}
export interface ModelDetails {history:ModelHistory[];usage:ModelUsage[];history_available:boolean;usage_available:boolean;deleted?:boolean}
export {sameModel};
const decode = S.decodeOption(S.fromJsonString(S.JsonObject));
export const parseParameters = (raw: string) => Option.getOrUndefined(decode(raw));
export function modelErrors(model:DeviceModel,schema:ProtocolSchema|undefined,raw:string):Record<string,string>{
 const errors:Record<string,string>={};
 for(const key of ['command_limit','reduction'] as const)if(!Number.isFinite(model[key])||model[key]<=0)errors[key]='请输入大于 0 的数值';
 if(model.command_mode==='torque'&&(!Number.isFinite(model.torque_nm_at_limit)||Number(model.torque_nm_at_limit)<=0))errors.torque_nm_at_limit='请输入大于 0 的力矩';
 if(model.torque_nm_at_limit!==null&&(!Number.isFinite(model.torque_nm_at_limit)||model.torque_nm_at_limit<=0))errors.torque_nm_at_limit='请输入大于 0 的力矩';
 if(!model.parameter_source?.trim())errors.parameter_source='请填写参数来源';
 if(!schema)errors.protocol='协议定义不可用';
 else if(model.command_mode!==schema.command_mode)errors.command_mode='控制模式与协议不匹配';
 const parsed = parseParameters(raw);
 if (!parsed) return {...errors, parameters:'JSON 格式不完整'};
 if (!sameModel(parsed, model.parameters)) return {...errors, parameters:'协议参数与表单不一致'};
 if(model.protocol==='float_velocity' && ['drive','control_mode','mit','servo'].some(key=>Object.hasOwn(parsed,key)))
  errors.parameters='请在机器人组件中设置单台电机的指令模式和仿真伺服参数。';
 for(const field of schema?.fields||[]){
  const value=model.parameters[field.key]===undefined?field.default:model.parameters[field.key],values=field.kind==='can_ids'?(Array.isArray(value)?value:[]):[value];
  if(!values.length||values.some(v=>typeof v!=='number'||!Number.isFinite(v)||(field.kind!=='number'&&!Number.isInteger(v))||(field.exclusive_min?v<=field.min:v<field.min)||(field.max!==undefined&&v>field.max)))errors[field.key]='参数超出范围';
 }
 if(model.protocol==='dji_grouped'){
  if(!Array.isArray(model.parameters.command_ids)||model.parameters.command_ids.length!==Math.ceil(Number(model.parameters.max_id)/4))errors.command_ids='控制帧数量应为最大设备 ID 除以 4 后向上取整';
  if(Number(model.parameters.feedback_base)+Number(model.parameters.max_id)>2047)errors.feedback_base='反馈帧地址超出标准 CAN 范围';
 }
 if(model.protocol==='a0_current'&&Number(model.parameters.address_base)+Number(model.parameters.max_id)>2047)errors.address_base='收发帧地址超出标准 CAN 范围';
 return errors;
}

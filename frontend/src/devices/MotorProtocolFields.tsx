import {PropertyTextField as TextField} from '../ui/InspectorContext';
import {Box} from '@mui/material';
import type {DeviceModel,MotorConfiguration} from '../api';
function options(motor:MotorConfiguration){return (motor.protocol_config&&typeof motor.protocol_config==='object'?motor.protocol_config:{}) as Record<string,unknown>;}
export function invalidMotorProtocol(motor:MotorConfiguration,models:DeviceModel[]){
 if(models.find(m=>m.name===motor.model)?.protocol!=='a0_current')return false;
 const value=options(motor),speed=value.speed_rad_per_count,counts=value.encoder_counts_per_turn??65535;
 return typeof speed!=='number'||!Number.isFinite(speed)||speed<=0||typeof counts!=='number'||!Number.isInteger(counts)||counts<1||counts>65536;
}
export default function MotorProtocolFields({motor,models,disabled,onChange}:{motor:MotorConfiguration;models:DeviceModel[];disabled:boolean;onChange:(motor:MotorConfiguration)=>void}){
 if(models.find(m=>m.name===motor.model)?.protocol!=='a0_current')return null;
 const config=options(motor),speed=config.speed_rad_per_count,counts=config.encoder_counts_per_turn??65535;
 const update=(key:string,value:string)=>{const next={...config};if(value==='')delete next[key];else next[key]=Number(value);onChange({...motor,protocol_config:next});};
 return <Box data-parameter-pair sx={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:2}}>
  <TextField required type="number" label="速度换算（rad/s 每计数）" value={speed??''} disabled={disabled} error={typeof speed!=='number'||!Number.isFinite(speed)||speed<=0} onChange={e=>update('speed_rad_per_count',e.target.value)} slotProps={{htmlInput:{min:0,step:'any'}}}/>
  <TextField type="number" label="编码器每圈计数" value={counts} disabled={disabled} error={typeof counts!=='number'||!Number.isInteger(counts)||counts<1||counts>65536} onChange={e=>update('encoder_counts_per_turn',e.target.value)} slotProps={{htmlInput:{min:1,max:65536,step:1}}}/>
 </Box>;
}

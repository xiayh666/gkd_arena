import {useEffect,useState} from 'react';
import {Accordion,AccordionDetails,AccordionSummary,Stack,MenuItem,TextField,Typography} from '@mui/material';
import {ChevronDown} from 'lucide-react';
import PropertySection from '../ui/PropertySection';
import {PropertyRow,PropertyRows} from '../ui/PropertyRows';
import {deviceProducts,productFor} from './device-products';
import DeviceProductSpecifications from './DeviceProductSpecifications';
import type {DeviceModel} from '../api';
import type {ProtocolSchema,ProtocolField} from './device-models';
import {protocolDefaults} from './editing';
import {isDamiao,shaftLimit} from './damiao';
interface Props {blankProtocol?:boolean;draft:DeviceModel;parameters:string;readOnly:boolean;schemas:ProtocolSchema[];errors:Record<string,string>;patch:(patch:Partial<DeviceModel>)=>void;raw:(value:string)=>void}
export default function DeviceParameterForm({draft,parameters,readOnly,schemas,errors,patch,raw,blankProtocol=false}:Props){
 const schema=schemas.find(s=>s.id===draft.protocol),product=productFor(draft),input={readOnly};
 const damiao=isDamiao(draft),limit=shaftLimit(draft);
 const numeric=(label:string,key:'command_limit'|'reduction'|'torque_nm_at_limit',fallback?:number)=>{
  const value=draft[key];
  return <PropertyRow label={label}><TextField size="small" variant="standard" type="number"
    value={Number.isFinite(value)?value:readOnly?fallback??'':''}
    placeholder={fallback===undefined?undefined:String(fallback)}
    error={!!errors[key]} helperText={errors[key]}
    slotProps={{input,htmlInput:{'aria-label':label,step:'any'}}}
    onChange={event=>patch({[key]:event.target.value===''?(key==='torque_nm_at_limit'?null:NaN):Number(event.target.value)})}/>
  </PropertyRow>;
 };
 return <Stack spacing={3} sx={{pb:1}}>
  {product?.specifications&&<DeviceProductSpecifications product={product}/>}
  <PropertySection title={damiao || product?.specifications?'仿真控制映射':'电机能力'}>
  <PropertyRows>
   {damiao ? <>
    <PropertyRow label="指令模式"><Typography variant="body2" sx={{py:.5,fontSize:13}}>由机器人组件逐台设置</Typography></PropertyRow>
    {numeric('速度指令上限（rad/s）','command_limit')}
    {numeric('输出轴峰值（N·m）','torque_nm_at_limit',limit.fallback)}
    <PropertyRow label="反馈坐标"><Typography variant="body2" sx={{py:.5,fontSize:13}}>输出轴</Typography></PropertyRow>
   </> : <>
    <PropertyRow label="控制模式"><Typography variant="body2" sx={{py:.5,fontSize:13}}>{draft.command_mode==='torque'?'力矩':'速度'}</Typography></PropertyRow>
    {numeric('命令上限','command_limit')}{numeric('减速比','reduction')}{draft.command_mode==='torque'&&numeric('上限力矩（N·m）','torque_nm_at_limit')}
   </>}
  </PropertyRows>
  {damiao && <Typography variant="caption" color="text.secondary" sx={{lineHeight:1.65}}>
    {!readOnly && (limit.estimated
      ? '未匹配到产品，留空时仿真按 '+limit.fallback+' N·m 估算。'
      : '峰值留空时采用产品规格 '+limit.fallback+' N·m。')}
    传动比由组件设置。修改型号不会更新已有装配的参数快照。
  </Typography>}
  </PropertySection>
  <PropertySection title="通信协议">
  <PropertyRows>
   <PropertyRow label="协议"><TextField select size="small" variant="standard" value={draft.protocol} slotProps={{select:{inputProps:{'aria-label':'协议'},readOnly:readOnly||!schemas.length}}} onChange={event=>{const next=schemas.find(s=>s.id===event.target.value);if(next)patch(protocolDefaults(next,blankProtocol));}}>{schemas.map(s=><MenuItem key={s.id} value={s.id}>{damiao && s.id===draft.protocol?'达妙 CAN':s.name}</MenuItem>)}</TextField></PropertyRow>
   {(schema?.fields||[]).map(field=><ProtocolValue key={draft.protocol+':'+field.key} field={field} value={draft.parameters[field.key]===undefined?field.default:draft.parameters[field.key]} readOnly={readOnly} error={errors[field.key]} onChange={value=>patch({parameters:{...draft.parameters,[field.key]:value}})}/>)}
  </PropertyRows>
  </PropertySection>
  <PropertySection title="型号资料">
  <PropertyRows>
   <PropertyRow label="产品模型"><TextField select variant="standard" size="small" value={product?.key||''} slotProps={{select:{inputProps:{'aria-label':'产品模型'},readOnly}}} onChange={e=>patch({product_key:e.target.value||undefined})}><MenuItem value="">未关联</MenuItem>{deviceProducts.map(p=><MenuItem key={p.key} value={p.key}>{p.name}</MenuItem>)}</TextField></PropertyRow>
   <PropertyRow label="参数来源"><TextField variant="standard" size="small" multiline minRows={2} maxRows={6} value={draft.parameter_source} error={!!errors.parameter_source} helperText={errors.parameter_source} slotProps={{input,htmlInput:{'aria-label':'参数来源'}}} onChange={e=>patch({parameter_source:e.target.value})}/></PropertyRow>
  </PropertyRows>
  </PropertySection>
  <Accordion disableGutters elevation={0} sx={{background:'transparent','&::before':{display:'none'}}}><AccordionSummary expandIcon={<ChevronDown size={18}/>} sx={{px:0,minHeight:40,borderBottom:1,borderColor:'divider'}}><Typography variant="subtitle2">高级参数</Typography></AccordionSummary><AccordionDetails sx={{px:0,pt:2}}><TextField fullWidth multiline minRows={5} maxRows={12} label="协议参数 JSON" value={parameters} error={!!errors.parameters} helperText={errors.parameters} slotProps={{input:{readOnly,sx:{fontFamily:'monospace',fontSize:13}}}} onChange={e=>raw(e.target.value)}/></AccordionDetails></Accordion>
 </Stack>;
}
function ProtocolValue({field,value,readOnly,error,onChange}:{field:ProtocolField;value:unknown;readOnly:boolean;error?:string;onChange:(value:unknown)=>void}){
 const isList=field.kind==='can_ids',label=field.unit?`${field.label}（${field.unit}）`:field.label;
 const format=(value:unknown)=>isList&&Array.isArray(value)?value.map(v=>typeof v==='number'?'0x'+v.toString(16):String(v)).join(', '):String(value??'');
 const [text,setText]=useState(()=>format(value)),[focused,setFocused]=useState(false);
 useEffect(()=>{if(!focused)setText(format(value));},[value,focused]);
 return <PropertyRow label={label}><TextField size="small" variant="standard" value={text} error={!!error} helperText={error} slotProps={{input:{readOnly},htmlInput:{'aria-label':label}}} onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)} onChange={event=>{const text=event.target.value;setText(text);const number=(s:string)=>s.trim()!==''&&Number.isFinite(Number(s))?Number(s):s;onChange(isList?text.trim().split(/[,，]/).map(number):number(text));}}/></PropertyRow>;
}

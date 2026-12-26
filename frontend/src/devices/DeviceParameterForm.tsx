import {useEffect,useState} from 'react';
import {Accordion,AccordionDetails,AccordionSummary,Box,Stack,MenuItem,TextField,Typography} from '@mui/material';
import {ChevronDown} from 'lucide-react';
import PropertySection from '../ui/PropertySection';
import {PropertyRow,PropertyRows} from '../ui/PropertyRows';
import {deviceProducts,productFor} from './device-products';
import DeviceProductSpecifications from './DeviceProductSpecifications';
import type {DeviceModel} from '../api';
import type {ProtocolSchema,ProtocolField} from './device-models';
interface Props {blankProtocol?:boolean;draft:DeviceModel;parameters:string;readOnly:boolean;schemas:ProtocolSchema[];errors:Record<string,string>;patch:(patch:Partial<DeviceModel>)=>void;raw:(value:string)=>void}
export default function DeviceParameterForm({draft,parameters,readOnly,schemas,errors,patch,raw,blankProtocol=false}:Props){
 const schema=schemas.find(s=>s.id===draft.protocol),product=productFor(draft),input={readOnly};
 const numeric=(label:string,key:'command_limit'|'reduction'|'torque_nm_at_limit')=><PropertyRow label={label}><TextField size="small" variant="standard" type="number" value={Number.isFinite(draft[key])?draft[key]:''} error={!!errors[key]} helperText={errors[key]} slotProps={{input,htmlInput:{'aria-label':label,step:'any'}}} onChange={event=>patch({[key]:event.target.value===''?(key==='torque_nm_at_limit'?null:NaN):Number(event.target.value)})}/></PropertyRow>;
 return <Stack spacing={3} sx={{pb:1}}>
  {product?.specifications&&<DeviceProductSpecifications product={product}/>}
  <PropertySection title={product?.specifications?'仿真控制映射':'电机能力'}>
  <PropertyRows>
   <PropertyRow label="控制模式"><Typography variant="body2" sx={{py:.5,fontSize:13}}>{draft.command_mode==='torque'?'力矩':'速度'}</Typography></PropertyRow>
   {numeric('命令上限','command_limit')}{numeric(product?.specifications?'反馈换算比':'减速比','reduction')}{draft.command_mode==='torque'&&numeric('上限力矩（N·m）','torque_nm_at_limit')}
  </PropertyRows>
  </PropertySection>
  <PropertySection title="通信协议">
  <PropertyRows>
   <PropertyRow label="协议"><TextField select size="small" variant="standard" value={draft.protocol} slotProps={{select:{inputProps:{'aria-label':'协议'},readOnly:readOnly||!schemas.length}}} onChange={event=>{const next=schemas.find(s=>s.id===event.target.value);if(next)patch({protocol:next.id,command_mode:next.command_mode,...(blankProtocol?{parameters:{}}:{parameters:next.example.parameters,command_limit:next.example.command_limit,torque_nm_at_limit:next.example.torque_nm_at_limit})});}}>{schemas.map(s=><MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}</TextField></PropertyRow>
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

import {useEffect, useState} from 'react';
import InspectorField from '../ui/InspectorField';

export default function GroundFrictionField({value, disabled, onChange, label='驱动摩擦系数', maximum=100, placeholder='使用机器人默认值'}:{value:number|null|undefined;disabled:boolean;onChange:(value:number|null)=>void;label?:string;maximum?:number;placeholder?:string}) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(()=>{setText(value == null ? '' : String(value));setInvalid(false);},[value]);
  const commit=()=>{
    const raw=text.trim();
    if(raw===''){setInvalid(false);onChange(null);return;}
    const number=Number(raw);
    if(!Number.isFinite(number)||number<0||number>maximum){setInvalid(true);return;}
    setInvalid(false);setText(String(number));onChange(number);
  };
  return <InspectorField label={label} disabled={disabled} value={text}
    placeholder={placeholder} error={invalid} helperText={invalid?`请输入 0 至 ${maximum} 之间的数值`:''}
    slotProps={{htmlInput:{inputMode:'decimal'}}} onChange={event=>{setText(event.target.value);setInvalid(false);}}
    onBlur={commit} onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.querySelector('input')?.blur();}}/>;
}

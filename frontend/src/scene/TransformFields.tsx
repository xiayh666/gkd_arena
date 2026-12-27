import {Box} from '@mui/material';
import {Move3d} from 'lucide-react';
import InspectorField from '../ui/InspectorField';
import InspectorGroup from './InspectorGroup';
import type {SceneEdit} from './edits';

export default function TransformFields({entity,disabled,apply,degrees=false}:{
  entity:{id:string;translation_m:number[];yaw_rad:number}; disabled:boolean; degrees?:boolean; apply:(edit:SceneEdit)=>void;
}) {
  return <InspectorGroup title="变换" icon={Move3d} section="pose">
    <Box sx={{fontSize:12,color:'text.secondary'}}>初始位置 · m</Box>
    <Box sx={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:.75}}>
      {['X','Y','Z'].map((axis,i)=><Box component="label" key={axis} sx={{display:'flex',alignItems:'center',gap:.5,
        px:.75,py:.5,borderRadius:1,bgcolor:'action.hover',fontSize:12,'&:focus-within':{outline:'2px solid',outlineColor:'primary.main'}}}>
        <b style={{color:['#a7474f','#407848','#3c6a9a'][i]}}>{axis}</b>
        <input aria-label={degrees?axis+'（m）':axis+' 位置（米）'} type="number" step="0.1" disabled={disabled}
          value={entity.translation_m[i]} onChange={e=>{const value=e.target.valueAsNumber;
            if(Number.isFinite(value))apply({type:'coordinate',id:entity.id,axis:i,value});}}
          style={{width:'100%',minWidth:0,appearance:'textfield',border:0,outline:0,background:'transparent',font:'inherit',color:'inherit'}}/>
      </Box>)}
    </Box>
    <InspectorField type="number" label={degrees?'朝向（°）':'朝向（弧度）'} disabled={disabled}
      value={degrees?Number((entity.yaw_rad*180/Math.PI).toFixed(6)):entity.yaw_rad}
      slotProps={{htmlInput:{step:degrees?'any':0.1}}} onChange={e=>{const n=Number(e.target.value);
        if(Number.isFinite(n))apply({type:'pose',id:entity.id,value:{yaw_rad:degrees?n*Math.PI/180:n}});}}/>
  </InspectorGroup>;
}

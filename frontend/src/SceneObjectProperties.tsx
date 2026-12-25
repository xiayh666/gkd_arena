import {Box,Button,Checkbox,FormControlLabel,Stack,Typography} from '@mui/material';
import InspectorField from './InspectorField';
import PropertySection from './PropertySection';
import type {SceneObject} from './api';
export default function SceneObjectProperties({object,onChange,onRemove,disabled}:{object:SceneObject;onChange:(patch:Partial<SceneObject>)=>void;onRemove:()=>void;disabled:boolean}){
 const g=object.geometry;
 const number=(label:string,value:number,change:(v:number)=>void,min?:number)=><InspectorField size="small" type="number" label={label} value={value} disabled={disabled} error={!Number.isFinite(value)||(min!==undefined&&value<min)} slotProps={{htmlInput:{min,step:'any'}}} onChange={e=>change(Number(e.target.value))}/>;
 return <Stack spacing={3}>
  <Typography variant="h6">{object.id}</Typography>
  <PropertySection title="物体配置">
  <InspectorField size="small" label="物体标识" value={object.id} disabled={disabled} onChange={e=>onChange({id:e.target.value})}/>
  </PropertySection>
  <PropertySection title="初始位姿">
  <Stack spacing={1.25}>{['X（m）','Y（m）','Z（m）'].map((label,i)=><Box key={label}>{number(label,object.translation_m[i],v=>{const xyz=[...object.translation_m] as [number,number,number];xyz[i]=v;onChange({translation_m:xyz});})}</Box>)}</Stack>
  {number('朝向（°）',Number((object.yaw_rad*180/Math.PI).toFixed(6)),v=>onChange({yaw_rad:v*Math.PI/180}))}
  </PropertySection>
  <PropertySection title="几何与外观">
  {g.kind==='box'?<Stack spacing={1.25}>{['宽（m）','深（m）','高（m）'].map((label,i)=><Box key={label}>{number(label,g.size_m[i],v=>{const size=[...g.size_m] as [number,number,number];size[i]=v;onChange({geometry:{...g,size_m:size}});},0.001)}</Box>)}</Stack>:<>
   {number('半径（m）',g.radius_m,v=>onChange({geometry:{...g,radius_m:v}}),0.001)}
   {g.kind==='cylinder'&&number('高度（m）',g.height_m,v=>onChange({geometry:{...g,height_m:v}}),0.001)}
  </>}
  <InspectorField size="small" type="color" label="颜色" value={object.color} disabled={disabled} slotProps={{inputLabel:{shrink:true}}} onChange={e=>onChange({color:e.target.value})}/>
  </PropertySection>
  <PropertySection title="物理">
  <FormControlLabel label="固定物体" control={<Checkbox checked={object.mass_kg===null} disabled={disabled} onChange={(_,checked)=>onChange({mass_kg:checked?null:1})}/>}/>
  {object.mass_kg!==null&&number('质量（kg）',object.mass_kg,v=>onChange({mass_kg:v}),0.001)}
  </PropertySection>
  <Button color="error" disabled={disabled} onClick={onRemove}>移除物体</Button>
 </Stack>;
}

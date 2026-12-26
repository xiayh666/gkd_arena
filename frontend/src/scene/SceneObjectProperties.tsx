import {Box, Button, Checkbox, FormControlLabel, Stack} from '@mui/material';
import {useState} from 'react';
import type {SceneDraft, SceneObject} from '../api';
import InspectorField from '../ui/InspectorField';
import PropertySection from '../ui/PropertySection';
import {identifierIssue, type SceneEdit} from './edits';

type Fields = {draft:SceneDraft; disabled:boolean; apply:(command:SceneEdit) => void};

// Keep incomplete keystrokes local so clearing or typing through another
// object's name never breaks selection or enters the undo stack.
export function SceneIdentifier({draft, id, label, disabled, apply}: Fields & {id:string; label:string}) {
  const [pending, setPending] = useState<{id:string; text:string}>();
  const text = pending?.id === id ? pending.text : id;
  const issue = identifierIssue(draft, id, text);
  return <InspectorField label={label} value={text} disabled={disabled} error={!!issue} helperText={issue}
    onBlur={() => setPending(undefined)} onChange={event => {
      const name = event.target.value;
      if (identifierIssue(draft, id, name)) return setPending({id, text:name});
      setPending(undefined);
      apply({type:'rename', id, name});
    }}/>;
}

export default function SceneObjectProperties({object, draft, apply, disabled}: Fields & {object:SceneObject}) {
  const {id, geometry} = object;
  const number = (label:string, value:number, change:(v:number) => void, min?:number) =>
    <InspectorField type="number" label={label} value={value} disabled={disabled}
      error={!Number.isFinite(value) || (min !== undefined && value < min)}
      slotProps={{htmlInput:{min, step:'any'}}} onChange={event => change(Number(event.target.value))}/>;
  const dimension = (axis:number | 'height' | 'radius') => (value:number) => apply({type:'dimension', id, axis, value});
  return <Stack spacing={3}>
    <PropertySection title="物体配置">
      <SceneIdentifier label="物体标识" draft={draft} id={id} disabled={disabled} apply={apply}/>
    </PropertySection>
    <PropertySection title="初始位姿" section="pose">
      <Stack spacing={1.25}>{['X（m）','Y（m）','Z（m）'].map((label, axis) =>
        <Box key={label}>{number(label, object.translation_m[axis],
          value => apply({type:'coordinate', id, axis, value}))}</Box>)}</Stack>
      {number('朝向（°）', Number((object.yaw_rad * 180 / Math.PI).toFixed(6)),
        value => apply({type:'pose', id, value:{yaw_rad:value * Math.PI / 180}}))}
    </PropertySection>
    <PropertySection title="几何与外观" section="appearance">
      {geometry.kind === 'box' ? <Stack spacing={1.25}>{['宽（m）','深（m）','高（m）'].map((label, axis) =>
        <Box key={label}>{number(label, geometry.size_m[axis], dimension(axis), 0.001)}</Box>)}</Stack> : <>
        {number('半径（m）', geometry.radius_m, dimension('radius'), 0.001)}
        {geometry.kind === 'cylinder' && number('高度（m）', geometry.height_m, dimension('height'), 0.001)}
      </>}
      <InspectorField type="color" label="颜色" value={object.color} disabled={disabled}
        slotProps={{inputLabel:{shrink:true}}}
        onChange={event => apply({type:'object', id, value:{color:event.target.value}})}/>
    </PropertySection>
    <PropertySection title="物理" section="physics">
      <FormControlLabel label="固定物体" control={<Checkbox checked={object.mass_kg === null} disabled={disabled}
        onChange={(_,checked) => apply({type:'object', id, value:{mass_kg:checked ? null : 1}})}/>}/>
      {object.mass_kg !== null && number('质量（kg）', object.mass_kg,
        mass_kg => apply({type:'object', id, value:{mass_kg}}), 0.001)}
    </PropertySection>
    <Button color="error" disabled={disabled} onClick={() => apply({type:'remove', id})}>移除物体</Button>
  </Stack>;
}

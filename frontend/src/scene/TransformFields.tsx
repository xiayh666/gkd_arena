import {useRef, useState} from 'react';
import {Box, Tooltip} from '@mui/material';
import {Link2, Move3d} from 'lucide-react';
import type {SceneInstance, SceneObject} from '../api';
import InspectorGroup from './InspectorGroup';
import {rotationKeys, scaleConstraint, scaleRange} from './transform';
import type {SceneEdit} from './edits';

const axes = ['X','Y','Z'] as const;
const axisColors = ['#b44650','#28814a','#306ebc'];
const lightAxes = ['#ff999f','#83d69c','#90bdff'];
const degrees = 180 / Math.PI;

function ComponentField({index, label, value, disabled, step, scale, displayFactor = 1, change}: {
  index:number; label:string; value:number; disabled:boolean; step:number; scale?:boolean;
  displayFactor?:number; change:(value:number)=>void;
}) {
  // Keep incomplete decimal/negative input local. Only finite, valid values
  // reach the scene, so an empty field can never collapse a running model.
  // Escape must restore the exact stored radians, even if converting to
  // degrees and back would leave a slightly different value in the draft.
  const original = useRef(value);
  const [text, setText] = useState<string>();
  const invalid = text !== undefined && text !== '' && scale &&
    (Number(text) < scaleRange.minimum || Number(text) > scaleRange.maximum);
  return <Box component="label" sx={theme => ({
    display:'flex', minWidth:0, alignItems:'center', gap:.5, pl:.75, pr:.375, height:28, borderRadius:'5px',
    bgcolor:'action.hover', fontSize:12, opacity:disabled ? .6 : 1,
    boxShadow:invalid ? 'inset 0 0 0 1px '+theme.palette.error.main : undefined,
    '&:hover':{bgcolor:disabled ? undefined : 'action.selected'},
    '&:focus-within':{boxShadow:'inset 0 0 0 1.5px '+(invalid ? theme.palette.error.main : theme.palette.primary.main)},
    '& b':{fontSize:11, fontWeight:600, color:(theme.palette.mode === 'dark' ? lightAxes : axisColors)[index]},
    '& input':{minWidth:0, width:'100%', p:0, appearance:'textfield', bgcolor:'transparent',
      color:'inherit', outline:0, border:0, font:'inherit', fontVariantNumeric:'tabular-nums',
      '&::-webkit-inner-spin-button, &::-webkit-outer-spin-button':{appearance:'none'}},
  })}>
    <b>{axes[index]}</b>
    <input aria-label={axes[index]+' '+label} type="number" step={step} disabled={disabled}
      aria-invalid={!!invalid} min={scale ? scaleRange.minimum : undefined} max={scale ? scaleRange.maximum : undefined}
      title={invalid ? '缩放范围为 0.01 至 100' : undefined} value={text ?? Number((value * displayFactor).toFixed(6))}
      onFocus={event => { original.current = value; event.target.select(); }} onBlur={() => setText(undefined)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.stopPropagation();
          if (event.key === 'Escape' && value !== original.current) change(original.current);
          event.currentTarget.blur();
        }
      }}
      onChange={event => {
        const {valueAsNumber:n, value:raw} = event.target;
        setText(raw);
        if (Number.isFinite(n) && (!scale || (n >= scaleRange.minimum && n <= scaleRange.maximum)))
          change(n / displayFactor);
      }}/>
  </Box>;
}

export default function TransformFields({entity,disabled,apply}:{
  entity:SceneInstance | SceneObject; disabled:boolean; apply:(edit:SceneEdit)=>void;
}) {
  const {id} = entity;
  const constraint = scaleConstraint(entity);
  const link = constraint === 'radial' ? '圆柱的 X 和 Y 轴同步缩放' :
    constraint === 'uniform' ? ('geometry' in entity ? '球体保持等比缩放' : '机器人保持等比缩放，质量不变') : '';
  return <InspectorGroup title="变换" icon={Move3d} section="pose">
    <Box key={id} sx={{containerType:'inline-size'}}>
      <Box sx={{display:'grid', alignItems:'center', gridTemplateColumns:'54px repeat(3,minmax(0,1fr))',
        columnGap:.625, rowGap:.875, fontSize:13, color:'text.primary',
        '& > span':{display:'flex', alignItems:'center', gap:.5, color:'text.secondary'},
        '& small':{fontSize:11}, '@container (max-width: 248px)':{gridTemplateColumns:'repeat(3,minmax(0,1fr))',
          rowGap:.5, '& > span':{gridColumn:'1 / -1', mt:.25}}}}>
        <Box component="span">位置<small>m</small></Box>
        {axes.map((axis, index) => <ComponentField key={'t'+axis} label="位置（米）" index={index}
          disabled={disabled} value={entity.translation_m[index]} step={.1}
          change={value => apply({type:'coordinate', id, axis:index, value})}/>)}
        <Box component="span">旋转<small>°</small></Box>
        {rotationKeys.map((key, index) => <ComponentField key={key} label="旋转（°）" index={index}
          disabled={disabled} value={entity[key] ?? 0} displayFactor={degrees} step={1}
          change={value => apply({type:'pose', id, value:{[key]:value}})}/>)}
        <Box component="span">缩放{link && <Tooltip title={link} arrow>
          <Box component="i" aria-label={link} sx={{display:'inline-flex'}}><Link2 size={14}/></Box>
        </Tooltip>}</Box>
        {axes.map((axis, index) => <ComponentField key={'s'+axis} label="缩放" index={index}
          disabled={disabled} value={entity.scale?.[index] ?? 1} step={.01} scale
          change={value => apply({type:'scale', id, axis:index, value})}/>)}
      </Box>
    </Box>
  </InspectorGroup>;
}

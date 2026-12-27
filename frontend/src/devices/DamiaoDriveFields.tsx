import {useContext, useId, useState} from 'react';
import {Accordion, AccordionDetails, AccordionSummary, Box, IconButton, Input, MenuItem, OutlinedInput, Tooltip} from '@mui/material';
import {ChevronDown, RotateCcw, SlidersHorizontal} from 'lucide-react';
import type {MotorDrive} from '../api';
import {InspectorContext, PropertyTextField as TextField} from '../ui/InspectorContext';
import {changeDrive, damiaoModeLabels, damiaoModes, servoFields, servoIssue, servoParameters, type DamiaoMode} from './damiao';

const description: Record<DamiaoMode, string> = {
  mit:'电控逐帧给出目标位置、速度、Kp、Kd 和前馈力矩。',
  velocity:'速度环跟踪目标速度。',
  position_velocity:'按指定速度上限跟踪目标位置。',
  position_force:'跟踪目标位置，同时限制速度和电流。',
};

export default function DamiaoDriveFields({drive, disabled, onChange, reset, defaultAssembly}: {
  drive?: MotorDrive;
  disabled: boolean;
  onChange: (drive: MotorDrive) => void;
  reset?: () => void;
  defaultAssembly?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const compact = useContext(InspectorContext);
  const Field = compact ? Input : OutlinedInput;
  const id = useId();
  const keys = drive ? servoParameters(drive.control_mode) : [];
  const changed = keys.filter(key => drive?.servo?.[key] !== undefined).length;
  const invalid = keys.some(key => servoIssue(key, drive?.servo?.[key]));
  return <Box data-wide-field sx={{minWidth:0, containerType:'inline-size', overflowWrap:'anywhere'}}>
    <Box sx={{display:'flex', alignItems:'center', gap:.5, '--inspector-label':'94px',
      '@container (max-width: 260px)':{'--inspector-label':'78px'},
      '@container (max-width: 202px)':{'--inspector-label':'52px'}}}>
      <Box sx={{flex:1, minWidth:0}}>
        <TextField select size="small" fullWidth label="指令模式" disabled={disabled}
          value={drive?.control_mode ?? ''} slotProps={{select:{displayEmpty:true}, inputLabel:{shrink:true}}}
          onChange={event => {
            const mode = damiaoModes.find(value => value === event.target.value);
            if (mode) onChange(changeDrive(drive, mode));
          }}>
          {!drive && <MenuItem value="" disabled>未知</MenuItem>}
          {damiaoModes.map(mode => <MenuItem key={mode} value={mode}>{damiaoModeLabels[mode]}</MenuItem>)}
        </TextField>
      </Box>
      {reset && !disabled && <Tooltip title="恢复装配设置"><IconButton size="small" onClick={reset}
        aria-label="恢复装配设置" sx={{width:32, height:32, borderRadius:'8px'}}><RotateCcw size={15}/></IconButton></Tooltip>}
    </Box>
    <Box sx={{mt:.75, color:'text.secondary', fontSize:12, lineHeight:1.65}}>
      {drive ? description[drive.control_mode] : '装配未提供指令模式。'}
      {defaultAssembly ? '默认装配只读，复制 PROTO 后可编辑。' : '电控发送的指令需与该模式一致。修改此项不会切换电控发帧模式。'}
    </Box>
    {drive && !!keys.length && <Accordion disableGutters elevation={0} expanded={expanded || invalid}
      onChange={(_, open) => setExpanded(open)} slotProps={{transition:{unmountOnExit:true}}}
      sx={{mt:.75, bgcolor:'transparent', '&::before':{display:'none'}}}>
      <AccordionSummary id={id+'-toggle'} aria-controls={id+'-settings'} expandIcon={<ChevronDown size={16}/>}
        sx={{px:1, borderRadius:'8px', minHeight:34, bgcolor:'action.hover', fontSize:13, fontWeight:500,
          '& .MuiAccordionSummary-content':{my:.75, alignItems:'center', gap:.75, flexWrap:'wrap'},
          '&:hover':{bgcolor:'action.selected'}, '&.Mui-focusVisible':{outline:'2px solid', outlineColor:'primary.main'}}}>
        <Box component="span" sx={{display:'inline-flex', gap:.75, alignItems:'center'}}>
          <SlidersHorizontal size={14}/>仿真伺服参数
        </Box>
        <Box component="span" sx={{ml:'auto', mr:.5, color:invalid?'error.main':'text.secondary', fontSize:12}}>
          {invalid ? '请检查参数' : changed ? '已调整 ' + changed + ' 项' : '默认'}
        </Box>
      </AccordionSummary>
      <AccordionDetails sx={{p:0, pt:1.25}}>
        <Box sx={{display:'grid', rowGap:1.25, columnGap:3, gridTemplateColumns:'minmax(0,1fr)',
          '@container (min-width: 520px)':{gridTemplateColumns:'repeat(2, minmax(0, 1fr))'}}}>
          {keys.map(key => {
            const {label, unit, max} = servoFields[key];
            const value = drive.servo?.[key];
            const error = servoIssue(key, value);
            const inputId = id+'-'+key;
            return <Box key={key} sx={{display:'grid', alignItems:'center', columnGap:1.5, rowGap:.5,
              gridTemplateColumns:(compact ? '94px' : '116px')+' minmax(0,1fr)',
              '@container (max-width: 260px)':{gridTemplateColumns:'78px minmax(0,1fr)'},
              '@container (max-width: 166px)':{gridTemplateColumns:'minmax(0,1fr)'}}}>
              <Box component="label" htmlFor={inputId} sx={{fontSize:13, lineHeight:1.35,
                color:error?'error.main':'text.secondary'}}>
                {label}
                <Box component="span" sx={{display:'block', fontSize:11, lineHeight:1.4}}>{unit}</Box>
              </Box>
              <Field type="number" id={inputId} size="small" value={value ?? ''} disabled={disabled} placeholder="默认"
                error={!!error} aria-describedby={error?inputId+'-error':undefined}
                slotProps={{input:{min:0, max, step:'any', 'aria-label':label+'（'+unit+'）'}}}
                sx={{fontSize:13, minWidth:0, fontVariantNumeric:'tabular-nums',
                  '& input':{minWidth:0, MozAppearance:'textfield'},
                  '& input::-webkit-inner-spin-button, & input::-webkit-outer-spin-button':{WebkitAppearance:'none'}}}
                onChange={event => onChange(changeDrive(drive, drive.control_mode, {key, text:event.target.value}))}/>
              {error && <Box id={inputId+'-error'} sx={{gridColumn:'1 / -1', color:'error.main', fontSize:12}}>{error}</Box>}
            </Box>;
          })}
        </Box>
        <Box sx={{fontSize:12, color:'text.secondary', lineHeight:1.65, mt:1}}>
          留空使用仿真默认值。加减速度按输出轴计算。仿真伺服参数不会写入真实电机，也不影响 CAN 协议量程。
        </Box>
      </AccordionDetails>
    </Accordion>}
  </Box>;
}

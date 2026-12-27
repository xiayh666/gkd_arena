import {Box, ToggleButton, ToggleButtonGroup, Typography} from '@mui/material';
import {CircuitBoard} from 'lucide-react';
import InspectorGroup from './InspectorGroup';
import {ProgramControls, type RunActions} from './SceneRuntime';
import type {SceneEdit} from './edits';
import type {RobotEntity} from './scene-objects';

export default function InstancePrograms({target, run, disabled, apply}: {
  target: RobotEntity; run: RunActions; disabled: boolean; apply: (edit: SceneEdit) => void;
}) {
  const {id, instance, runtime, template} = target;
  const definitions = template?.programs ?? [];
  const all = instance.programs === null;
  return <InspectorGroup icon={CircuitBoard} title="实例程序" section="programs">
    {definitions.length > 0 && <Box sx={{display:'flex', alignItems:'center', justifyContent:'space-between',
      flexWrap:'wrap', gap:.5}}>
      <Typography color="text.secondary" sx={{fontSize:12}}>随场景启动</Typography>
      <ToggleButtonGroup size="small" exclusive value={all ? 'all' : 'custom'} disabled={disabled}
        aria-label="随场景启动" onChange={(_, value) => {
          if (value) apply({type:'programs', id, all:value === 'all'});
        }}
        sx={{bgcolor:'action.hover', p:.25, borderRadius:'7px',
          '& .MuiToggleButtonGroup-grouped':{px:1.25, py:.25, fontSize:12, fontWeight:500, lineHeight:'20px',
            m:0, border:0, borderRadius:'5px', '&.Mui-selected':{color:'primary.main', bgcolor:'background.paper',
              boxShadow:'0 1px 3px rgba(0,0,0,.12)'},
            '&.Mui-focusVisible':{outline:'2px solid', outlineColor:'primary.main'}}}}>
        <ToggleButton value="all" aria-label="使用定义中的全部程序" title="使用定义中的全部程序">全部</ToggleButton>
        <ToggleButton value="custom" aria-label="自选启动程序" title="单独选择随场景启动的程序">自选</ToggleButton>
      </ToggleButtonGroup>
    </Box>}
    <ProgramControls robot={runtime} run={run} definitions={definitions} enabled={instance.programs}
      disabled={disabled} onChange={(program, enabled) => apply({type:'program', id, program, enabled})}/>
  </InspectorGroup>;
}

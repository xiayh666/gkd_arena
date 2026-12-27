import {useId} from 'react';
import {Box, Stack, Typography} from '@mui/material';
import {armPoints, type Point} from '../../teaching/heavy-arm-drag';
import type {JointVector} from './protocol';

// The side view follows the arm's yaw. The plan view stays in the base
// frame. Both use the same offsets and tool centre as the XYZ readout.
function project(q:JointVector, top:boolean):Point[] {
  const yaw = q[0], c = Math.cos(yaw), s = Math.sin(yaw);
  const links = armPoints(q).map(([y,z]):Point => {
    const forward = y * 1000 + .00538;
    return top ? [-2.3*c - forward*s, -2.3*s + forward*c] : [forward, z*1000 + 102.15];
  });
  return [[0,0], ...links];
}

type Props = {actual?:JointVector; target?:JointVector; hideTitle?:boolean};
function Projection({top, actual, target}:Props & {top:boolean}) {
  const id = useId();
  const measured = actual ? project(actual,top) : [];
  const predicted = target ? project(target,top) : [];
  const points = [...measured,...predicted];
  const bounds = (index:number) => {
    const values = points.map(p => p[index]);
    return [Math.min(-50, ...values), Math.max(50, ...values)];
  };
  const [left,right] = bounds(0), [bottom,upper] = bounds(1);
  const scale = Math.min(.48, 232/(right-left), 128/(upper-bottom));
  const ox = 142 - (left+right)*scale/2, oy = 88 + (upper+bottom)*scale/2;
  const grid = scale * 100;
  const label = top ? '俯视' : '侧视';
  const arm = (points:Point[], plan:boolean) => {
    const path = points.map(([x,y]) => [ox+x*scale,oy-y*scale]);
    return <Box component="g" sx={{color:plan?'primary.main':'success.main'}}>
      <polyline points={path.join(' ')} fill="none" stroke="currentColor" strokeLinecap="round"
        strokeWidth={plan?4:6} strokeDasharray={plan && actual ? '6 4' : undefined} opacity={plan?1:.78}/>
      {path.slice(1).map(([x,y],i) => <circle key={i} cx={x} cy={y} r={i===3?6.25:4.25}
        fill={plan?'white':'currentColor'} stroke="currentColor" strokeWidth={2.4}/>)}
    </Box>;
  };
  return <Box sx={{minWidth:0}}>
    <Box sx={{display:'flex',alignItems:'center',justifyContent:'space-between',mb:.75,px:.5}}>
      <Typography variant="caption" sx={{fontWeight:600}}>{label}</Typography>
      <Typography variant="caption" sx={{color:'text.secondary',fontSize:11}}>{top?'X →　Y ↑':'前向 →　Z ↑'}</Typography>
    </Box>
    <Box component="svg" role="img" aria-label={'左臂'+label+'图'} viewBox="0 0 284 176"
    sx={{display:'block',width:'100%',maxHeight:252,color:'text.secondary',borderRadius:'8px',bgcolor:'#f6f4fa'}}>
    <defs><pattern id={id} width={grid} height={grid} x={ox} y={oy} patternUnits="userSpaceOnUse">
      <path d={'M0 '+grid+' V0 H'+grid} opacity=".18" stroke="currentColor" fill="none"/>
    </pattern></defs>
    <rect width="284" height="176" fill={'url(#'+id+')'}/>
    <path d={'M0 '+oy+' H284 M'+ox+' 0 V176'} stroke="currentColor" opacity=".25"/>
    <rect x={ox-5} y={oy-3} width={10} height={6} fill="currentColor" rx="1"/>
    {actual && arm(measured,false)}
    {target && arm(predicted,true)}
    </Box>
  </Box>;
}

export default function PoseDiagram(props:Props) {
  return <Stack sx={{gap:1}}>
    <Stack direction="row" sx={{gap:1.5,flexWrap:'wrap',alignItems:'center'}}>
      {!props.hideTitle && <Typography variant="subtitle2">左臂姿态</Typography>}
      {props.target && <Typography variant="caption" sx={{color:'primary.main'}}>○ 目标</Typography>}
      {props.actual && <Typography variant="caption" sx={{color:'success.dark'}}>● 反馈</Typography>}
      <Typography variant="caption" sx={{ml:'auto',color:'text.secondary'}}>每格 100 mm</Typography>
    </Stack>
    <Box sx={{display:'grid',gap:1,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,126px),1fr))',
      '@container (min-width: 660px) and (max-width: 894px)':{gridTemplateColumns:'minmax(0,1fr)'}}}>
      <Projection {...props} top={false}/>
      <Projection {...props} top/>
    </Box>
  </Stack>;
}

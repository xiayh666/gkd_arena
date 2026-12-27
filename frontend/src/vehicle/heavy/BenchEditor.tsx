import {useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ComponentType, type ReactNode} from 'react';
import {Box, Button, Slider, Stack, Tab, Tabs, Typography} from '@mui/material';
import {Box as Cube, ChartNoAxesCombined, Move3d, Play, RotateCcw, SlidersHorizontal, Square} from 'lucide-react';
import {fk, rad, type Pose} from '../../teaching/arm-se3';
import {jointStep, quantizeFeedback, type HeavySnapshot, type JointVector} from './protocol';
import {axes, draft, illustration, point, preview, referenceLimits, xyz, type Mode, type Travel} from './preview';
import PoseDiagram from './PoseDiagram';
import type {ArmViewProps} from '../../teaching/ArmView';

type Props = {
  draftKey:string;
  scene?:ComponentType<ArmViewProps>;
  embedded?:boolean;
  allowScene?:boolean;
  children:ReactNode; feedback?:HeavySnapshot; limits?:Travel;
  execute?:(q:JointVector) => boolean; stop?:() => void; releasing:boolean;
};

// A focused motion button cannot double as a keyboard shortcut for another
// dock. Stop stays keyboard accessible, including while recovering.
export function blockActivationKey(event:KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    event.stopPropagation();
  }
}

function NumberEntry({name, value, change}:{name:string; value:string; change:(v:string) => void}) {
  return <Box component="input" aria-label={name} type="number" step="any" value={value}
    onChange={e => change(e.target.value)}
    sx={{width:'100%',minWidth:0,boxSizing:'border-box',py:.65,px:.75,border:1,borderColor:'divider',
      borderRadius:'8px',bgcolor:'#fff',textAlign:'right',font:'inherit',fontVariantNumeric:'tabular-nums',color:'text.primary',
      '&:hover':{borderColor:'text.primary'},'&:focus':{outline:2,outlineColor:'primary.main'}}}/>;
}

const read = (x:number|undefined, digits = 2) => x == null ? '—' : x.toFixed(digits);

// The parent keys the editor by run, feedback availability and limits. Keep
// the preview still while fresh readings arrive, until the operator resyncs.
export default function BenchEditor({children, feedback, limits, execute, stop, releasing, draftKey, scene:Scene,
  allowScene=true, embedded=false}:Props) {
  const actual = feedback?.joints ?? undefined;
  const ranges = limits ?? referenceLimits;
  const measured = actual && quantizeFeedback(actual, ranges);
  const [input, setInput] = useState(() => draft('joints', measured ?? actual ?? illustration(ranges)));
  const [edited, setEdited] = useState(false);
  const [three, setThree] = useState(embedded);
  const [sceneState, setSceneState] = useState<'loading'|'ready'|'unavailable'>('loading');
  const availability = useCallback((state:typeof sceneState) => {
    setSceneState(previous => state === 'loading' && previous === 'unavailable' ? previous : state);
    if (state === 'unavailable') setThree(false);
  }, []);
  // Start 3D work only by request and before a lease. Keep a prepared
  // viewport, otherwise return to projections without delaying control.
  if (three && !allowScene && sceneState !== 'ready') setThree(false);
  const generation = useMemo(() => ({}), [draftKey, input.mode, three]);
  const live = useRef<object | null>(null);
  useLayoutEffect(() => {
    live.current = generation;
    return () => { live.current = null; };
  }, [generation]);
  const [previous, setPrevious] = useState(draftKey);
  // Reset the draft before committing another run, while keeping the
  // viewport and decoded geometry mounted across feedback transitions.
  if (previous !== draftKey) {
    setPrevious(draftKey);
    setInput(draft('joints', measured ?? actual ?? illustration(ranges)));
    setEdited(false);
  }
  const {target, issue, residual} = useMemo(() => preview(input, ranges), [input, draftKey]);
  // Measurements can lie just outside the terminal's motion grid. Compare
  // channels without modifying readings or extending command limits.
  const distinct = target && measured && target.some((x,i) => x !== measured[i]);
  const eligible = !!execute && edited && !issue && !!distinct;
  function change(i:number, value:string) {
    setInput(before => ({...before, fields:before.fields.map((x,j) => j === i ? value : x)}));
    setEdited(true);
  }
  function reset(mode:Mode, seed:JointVector) {
    setInput(draft(mode, seed));
    setEdited(false);
  }
  function send() {
    if (!eligible || !target || !execute) return;
    if (execute(target)) setEdited(false);
  }
  const positions = actual && point(actual), goal = target && point(target);
  const shown = target ?? input.seed;
  const marker = fk(shown);
  if (input.mode === 'xyz' && target) marker.p.fromArray(input.fields.map(Number)).multiplyScalar(.001);
  function move({p}:Pose) {
    if (live.current !== generation || input.mode !== 'xyz' || (feedback && !execute)) return;
    const fields = p.toArray().map(x => (x*1000).toFixed(2));
    setInput(before => ({...before, fields}));
    setEdited(true);
  }
  const section = (mode:Mode) => {
    const editable = input.mode === mode, joint = mode === 'joints';
    const labels = joint ? axes : xyz;
    const goalFor=(i:number)=>read(joint ? target && target[i]/rad : goal?.[i]);
    if(!editable&&embedded)return <Stack component="section" aria-label={joint?'关节角度':'基座坐标系'} spacing={1.25}>
      <Typography variant="caption" sx={{color:'text.secondary'}}>
        {joint?'关节量化目标 · °':'末端量化目标 · mm'}
      </Typography>
      <Box sx={{display:'grid',gridTemplateColumns:'repeat('+labels.length+',minmax(0,1fr))',gap:1}}>
        {labels.map((label,i)=><Stack key={label} spacing={.5}>
          <Typography variant="caption" sx={{color:'text.secondary'}}>{label}</Typography>
          <Box component="output" aria-label={label+'量化目标'} sx={{fontWeight:600,fontSize:15,color:'primary.main'}}>
            {goalFor(i)}
          </Box>
        </Stack>)}
      </Box>
    </Stack>;
    const slider=editable&&joint;
    const wide=embedded?'@container (min-width: 365px)':'@container (min-width: 455px)';
    const columns='minmax(38px,1fr) '+(editable?'minmax(78px,102px) ':'')+
      'minmax(58px,1fr)'+(embedded?'':' minmax(52px,1fr)');
    const aligned={display:'grid',alignItems:'center',gridTemplateColumns:columns,columnGap:1,
      ...(slider?{[wide]:{gridTemplateColumns:'38px minmax(124px,1fr) 94px 64px'+(embedded?'':' 64px'),columnGap:1.5}}:{})};
    return <Box component="section" aria-label={joint?'关节角度':'基座坐标系'}
      sx={{containerType:'inline-size',fontSize:13,textAlign:'right',fontVariantNumeric:'tabular-nums'}}>
      <Box sx={{...aligned,fontSize:12,color:'text.secondary',pb:.75}}>
        <Box component="span" sx={{textAlign:'left'}}>{joint?'轴 / °':'轴 / mm'}</Box>
        {slider&&<Box component="span" sx={{display:'none',textAlign:'left',[wide]:{display:'block'}}}>关节行程</Box>}
        {editable && <span>输入</span>}
        <Box component="span" sx={{color:'primary.main'}}>量化目标</Box>
        {!embedded && <span>反馈</span>}
      </Box>
      {labels.map((label,i) => {
        const [lo,hi] = ranges[i];
        const value = Number(input.fields[i]) * rad;
        const channel = Math.round((Number.isFinite(value) ? value : input.seed[i]) / jointStep);
        return <Box key={label} sx={{...aligned,py:editable?1:.5,borderTop:editable?1:0,borderColor:'divider'}}>
          <Box component="span" sx={{textAlign:'left',fontWeight:500}}>{label}</Box>
          {editable && <NumberEntry name={label+'目标'+(joint?'（度）':'（毫米）')} value={input.fields[i]}
            change={raw => change(i,raw)}/>}
          <Box component="output" aria-label={label+'量化目标'} sx={{color:'primary.main',fontWeight:600}}>
            {goalFor(i)}
          </Box>
          {!embedded && <span>{read(joint ? actual && actual[i]/rad : positions?.[i])}</span>}
          {slider && <Box sx={{gridColumn:'1/-1',display:'grid',gridTemplateColumns:'54px minmax(0,1fr) 54px',
            alignItems:'center',columnGap:1.25,fontSize:11,color:'text.secondary',pt:.75,
            '& > span:first-of-type':{textAlign:'left'},
            [wide]:{gridColumn:2,gridRow:1,gridTemplateColumns:'1fr 1fr',px:.75,pt:0,
              '& .MuiSlider-root':{gridColumn:'1/-1',gridRow:1}}}}>
            <span>{(lo/rad).toFixed(2)}°</span>
            <Slider aria-label={label+'微调'} size="small" min={Math.round(lo/jointStep)} max={Math.round(hi/jointStep)}
              value={channel} getAriaValueText={n => (n*jointStep/rad).toFixed(2)+' 度'}
              sx={{py:1.25,height:3,'& .MuiSlider-thumb':{boxShadow:'0 0 0 2px white'}}} onChange={(_,n) => {
                if (typeof n === 'number') change(i,(n*jointStep/rad).toFixed(2));
              }}/>
            <span>{(hi/rad).toFixed(2)}°</span>
          </Box>}
        </Box>;
      })}
    </Box>;
  };
  return <Stack sx={{height:'100%',minHeight:0,
    '& .MuiButton-root':{borderRadius:'8px',px:1.25,minHeight:33,boxShadow:'none'},
    '& .MuiOutlinedInput-root,& .MuiAlert-root':{borderRadius:'8px'},
    '& .MuiTypography-caption':{lineHeight:1.55},
    '& .MuiButton-root.Mui-focusVisible':{outline:2,outlineColor:'primary.main',outlineOffset:2}}}>
    <Box sx={{flex:1,minHeight:0,overflow:'auto'}}>
      <Stack sx={{gap:1,px:2,py:1.5,borderBottom:1,borderColor:'divider'}}>{children}</Stack>
      <Box sx={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:2,p:1.5,
        '@container (min-width: 660px)':{gap:3,p:2.5,gridTemplateColumns:'minmax(0,1fr) minmax(312px,.86fr)'}}}>
        <Stack sx={{gap:1.5,minWidth:0}}>
          {Scene && <Stack direction="row" sx={{alignItems:'center',gap:1}}>
            <Typography variant="subtitle2" sx={{mr:'auto',fontWeight:600}}>{three?'三维姿态':'左臂姿态'}</Typography>
            <Button size="small" disabled={!allowScene && !three}
              startIcon={three?<ChartNoAxesCombined size={16}/>:<Cube size={16}/>}
              onClick={() => {setSceneState('loading'); setThree(value => !value);}}>
              {three?'查看投影':'查看三维'}
            </Button>
          </Stack>}
          {three && Scene ? <>
            <Box sx={{borderRadius:'10px',overflow:'hidden',height:embedded?'clamp(250px,50vh,396px)':'clamp(238px,42vh,420px)',position:'relative',isolation:'isolate',
              '@container (max-width: 659px)':{height:'clamp(200px,min(65cqw,34dvh),300px)'}}}>
              <Scene referenceOnly onAvailability={availability} realtime={!embedded} side={0} actual={[actual ?? shown,[0,0,0,0]]}
                solution={shown} goal={marker} mode="translate" disabled={input.mode !== 'xyz' || (!!feedback && !execute)}
                onMove={move}/>
            </Box>
            <Typography variant="caption" sx={{color:'text.secondary'}}>
              {actual ? '实心为反馈，青色为预览。' : '仅展示左臂参考姿态。'}
              {input.mode === 'xyz' ? '拖动坐标轴可调整末端预览。' : '拖动旋转视角，滚轮缩放。'}
            </Typography>
          </> : <PoseDiagram actual={actual} target={target} hideTitle={!!Scene}/>}
          {!embedded && <Stack sx={{gap:1,pt:1.5,borderTop:1,borderColor:'divider'}}>
            <Typography variant="caption" sx={{fontWeight:600}}>编码器速度 · rad/s</Typography>
            <Box sx={{display:'grid',gridTemplateColumns:'repeat(4, minmax(0,1fr))',gap:.5}}>
              {axes.map((name,i) => <Stack key={name} sx={{gap:.25}}>
                <Typography variant="caption" sx={{color:'text.secondary'}}>{name}</Typography>
                <Typography variant="body2">{read(feedback?.velocities?.[i],3)}</Typography>
              </Stack>)}
            </Box>
          </Stack>}
          {sceneState === 'unavailable' && <Typography variant="caption" sx={{color:'text.secondary'}}>
            三维视图不可用，已切换到投影。
          </Typography>}
          <Typography variant="caption" sx={{color:'text.secondary'}}>
            {limits ? '终端限位' : '内置限位'} · {embedded ? '仅预览，' : '编码器限速 0.10 rad/s，加速度 0.40 rad/s²。'}未检查碰撞。
          </Typography>
        </Stack>
        {/* Discard captured slider pointers and focused inputs from an old run. */}
        <Stack key={draftKey} sx={{minWidth:0,gap:1.25}}>
          <Tabs value={input.mode} variant="fullWidth" aria-label="左臂示教方式"
            onChange={(_,mode:Mode) => reset(mode, issue ? input.seed : target ?? input.seed)}
            sx={{minHeight:42,borderBottom:1,borderColor:'divider',
              '& .MuiTab-root':{minHeight:42,minWidth:0,px:1,py:.5,borderRadius:'8px 8px 0 0',fontSize:13,
                '&:hover':{bgcolor:'action.hover'},'&.Mui-focusVisible':{outline:'2px solid',outlineOffset:-3}},
              '& .Mui-selected':{bgcolor:'#f2edf9'},'& .MuiTabs-indicator':{height:3,borderRadius:'3px 3px 0 0'}}}>
            <Tab value="joints" label="关节微调" iconPosition="start" icon={<SlidersHorizontal size={16}/>}/>
            <Tab value="xyz" label="末端 XYZ" iconPosition="start" icon={<Move3d size={16}/>}/>
          </Tabs>
          {section(input.mode)}
          {input.mode === 'xyz' && <Typography variant="caption" sx={{color:'text.secondary'}}>
            左臂基座坐标系，末端方向随解算变化。{residual != null && !issue && '量化后偏差 '+residual.toFixed(2)+' mm。'}
          </Typography>}
          <Box sx={{borderTop:1,borderColor:'divider',pt:1.5}}>{section(input.mode === 'xyz' ? 'joints' : 'xyz')}</Box>
        </Stack>
      </Box>
    </Box>
    <Stack sx={{gap:.75,px:2,py:1.25,borderTop:1,borderColor:'divider',bgcolor:'#f8f6fc',
      '@container (max-width: 340px)':{px:1}}}>
      {actual && !measured ? <Typography role="alert" variant="caption" sx={{color:'error.main'}}>
        反馈超出规划边界一格以上，已禁止执行。
      </Typography> : issue ? <Typography role="alert" variant="caption" sx={{color:'error.main'}}>{issue}</Typography>
        : execute && <Typography variant="caption" sx={{color:'text.secondary'}}>
          {!edited ? '调整目标后可执行。' : !distinct ? '量化后的目标与当前反馈相同。' : '请核对量化目标，确认运动范围内无人。'}
        </Typography>}
      <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap',justifyContent:'flex-end'}}>
        <Button size="small" startIcon={<RotateCcw size={15}/>} sx={{mr:'auto'}}
          onClick={() => reset(input.mode, measured ?? actual ?? illustration(ranges))}>{actual?'同步反馈':'重置预览'}</Button>
        {!embedded && <><Button variant="contained" size="small" disabled={!eligible} onClick={send}
          onKeyDown={blockActivationKey} onKeyUp={blockActivationKey}
          startIcon={<Play size={15}/>}>执行目标</Button>
        <Button variant="contained" color="error" size="small" disabled={!stop} onClick={stop}
          sx={{'@container (max-width: 340px)':{order:-1}}}
          startIcon={<Square size={14}/>}>{releasing?'正在释放':'停止并释放'}</Button></>}
      </Stack>
    </Stack>
  </Stack>;
}

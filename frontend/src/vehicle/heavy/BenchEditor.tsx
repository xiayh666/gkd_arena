import {Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ComponentType, type ReactNode} from 'react';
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
      borderRadius:'8px',bgcolor:'background.paper',textAlign:'right',font:'inherit',color:'text.primary',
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
    return <Box component="section" aria-label={joint?'关节角度':'基座坐标系'}
      sx={{display:'grid',gap:.75,alignItems:'center',fontSize:13,textAlign:'right',
        gridTemplateColumns:'auto '+(editable?'minmax(58px,1.3fr) ':'')+'minmax(0,1fr)'+(embedded?'':' minmax(0,1fr)')}}>
      <Typography variant="caption" align="left" color="text.secondary">{joint?'轴 / °':'轴 / mm'}</Typography>
      {editable && <Typography variant="caption" color="text.secondary">输入</Typography>}
      <Typography variant="caption" color="primary.main">量化目标</Typography>
      {!embedded && <Typography variant="caption" color="text.secondary">反馈</Typography>}
      {labels.map((label,i) => {
        const [lo,hi] = ranges[i];
        const value = Number(input.fields[i]) * rad;
        const channel = Math.round((Number.isFinite(value) ? value : input.seed[i]) / jointStep);
        return <Fragment key={label}>
          <Box component="span" sx={{textAlign:'left'}}>{label}</Box>
          {editable && <NumberEntry name={label+'目标'+(joint?'（度）':'（毫米）')} value={input.fields[i]}
            change={raw => change(i,raw)}/>}
          <Box component="output" aria-label={label+'量化目标'} sx={{color:'primary.main',fontWeight:600}}>
            {read(joint ? target && target[i]/rad : goal?.[i])}
          </Box>
          {!embedded && <span>{read(joint ? actual && actual[i]/rad : positions?.[i])}</span>}
          {editable && joint && <Stack direction="row" sx={{gridColumn:'1/-1',alignItems:'center',gap:1.5,
            fontSize:11,color:'text.secondary',mb:.25}}>
            <span>{(lo/rad).toFixed(2)}°</span>
            <Slider aria-label={label+'微调'} size="small" min={Math.round(lo/jointStep)} max={Math.round(hi/jointStep)}
              value={channel} getAriaValueText={n => (n*jointStep/rad).toFixed(2)+' 度'}
              sx={{py:1,flex:1}} onChange={(_,n) => {
                if (typeof n === 'number') change(i,(n*jointStep/rad).toFixed(2));
              }}/>
            <span>{(hi/rad).toFixed(2)}°</span>
          </Stack>}
        </Fragment>;
      })}
    </Box>;
  };
  return <Stack sx={{height:'100%',minHeight:0}}>
    <Box sx={{flex:1,minHeight:0,overflow:'auto'}}>
      <Stack sx={{gap:1,p:1.5,borderBottom:1,borderColor:'divider'}}>{children}</Stack>
      <Box sx={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:2,p:1.75,
        '@container (min-width: 660px)':{gridTemplateColumns:'minmax(0,1fr) minmax(312px,.92fr)'}}}>
        <Stack sx={{gap:1.5,minWidth:0}}>
          {Scene && <Stack direction="row" sx={{alignItems:'center',gap:1}}>
            <Typography variant="subtitle2" sx={{mr:'auto'}}>{three?'三维姿态':'左臂姿态'}</Typography>
            <Button size="small" disabled={!allowScene && !three}
              startIcon={three?<ChartNoAxesCombined size={16}/>:<Cube size={16}/>}
              onClick={() => {setSceneState('loading'); setThree(value => !value);}}>
              {three?'查看投影':'查看三维'}
            </Button>
          </Stack>}
          {three && Scene ? <>
            <Box sx={{height:embedded?'clamp(250px,50vh,396px)':'clamp(238px,42vh,420px)',position:'relative',isolation:'isolate',
              '@container (max-width: 659px)':{height:'clamp(200px,min(65cqw,34dvh),300px)'}}}>
              <Scene referenceOnly onAvailability={availability} realtime={!embedded} side={0} actual={[actual ?? shown,[0,0,0,0]]}
                solution={shown} goal={marker} mode="translate" disabled={input.mode !== 'xyz' || (!!feedback && !execute)}
                onMove={move}/>
            </Box>
            <Typography variant="caption" color="text.secondary">
              {actual ? '实心为反馈，青色为预览。' : '仅展示左臂参考姿态。'}
              {input.mode === 'xyz' ? '拖动坐标轴可调整末端预览。' : '拖动旋转视角，滚轮缩放。'}
            </Typography>
          </> : <PoseDiagram actual={actual} target={target} hideTitle={!!Scene}/>}
          {!embedded && <Stack sx={{gap:.5}}>
            <Typography variant="caption" color="text.secondary">编码器速度 · rad/s</Typography>
            <Box sx={{display:'grid',gridTemplateColumns:'repeat(4, minmax(0,1fr))',gap:.5}}>
              {axes.map((name,i) => <Stack key={name}>
                <Typography variant="caption" color="text.secondary">{name}</Typography>
                <Typography variant="body2">{read(feedback?.velocities?.[i],3)}</Typography>
              </Stack>)}
            </Box>
          </Stack>}
          {sceneState === 'unavailable' && <Typography variant="caption" color="text.secondary">
            三维视图不可用，已切换到投影。
          </Typography>}
          <Typography variant="caption" color="text.secondary">
            {limits ? '终端限位' : '内置限位'} · {embedded ? '仅预览，' : '编码器限速 0.10 rad/s，加速度 0.40 rad/s²。'}未检查碰撞。
          </Typography>
        </Stack>
        {/* Discard captured slider pointers and focused inputs from an old run. */}
        <Stack key={draftKey} sx={{minWidth:0,gap:1.25}}>
          <Tabs value={input.mode} variant="fullWidth" aria-label="左臂示教方式"
            onChange={(_,mode:Mode) => reset(mode, issue ? input.seed : target ?? input.seed)}
            sx={{minHeight:38,borderBottom:1,borderColor:'divider',
              '& .MuiTab-root':{minHeight:38,minWidth:0,px:1,py:.5},'& .Mui-selected':{bgcolor:'action.selected'}}}>
            <Tab value="joints" label="关节微调" iconPosition="start" icon={<SlidersHorizontal size={16}/>}/>
            <Tab value="xyz" label="末端 XYZ" iconPosition="start" icon={<Move3d size={16}/>}/>
          </Tabs>
          {section(input.mode)}
          {input.mode === 'xyz' && <Typography variant="caption" color="text.secondary">
            左臂基座坐标系，末端方向随解算变化。{residual != null && !issue && '量化后偏差 '+residual.toFixed(2)+' mm。'}
          </Typography>}
          <Box sx={{borderTop:1,borderColor:'divider',pt:1}}>{section(input.mode === 'xyz' ? 'joints' : 'xyz')}</Box>
        </Stack>
      </Box>
    </Box>
    <Stack sx={{gap:.75,px:1.5,py:1,borderTop:1,borderColor:'divider',bgcolor:'background.paper',
      '@container (max-width: 340px)':{px:1}}}>
      {actual && !measured ? <Typography role="alert" variant="caption" color="error.main">
        反馈超出规划边界一格以上，已禁止执行。
      </Typography> : issue ? <Typography role="alert" variant="caption" color="error.main">{issue}</Typography>
        : execute && <Typography variant="caption" color="text.secondary">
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

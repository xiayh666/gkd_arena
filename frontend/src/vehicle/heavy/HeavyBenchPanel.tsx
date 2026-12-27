import {lazy, Suspense, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType} from 'react';
import {
  Alert, Box, Button, Checkbox, LinearProgress, FormControlLabel, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import {TabNode, type Model} from 'flexlayout-react';
import {KeyRound, Plug, Unplug} from 'lucide-react';
import type {Definition} from '../../api';
import type {Nuc} from '../registry';
import {mono} from '../enrollment/Window';
import {feedbackLifetime, quantizeFeedback} from './protocol';
import {useHeavyBench, type HeavyBench, type HeavySnapshot} from './useHeavyBench';
import BenchEditor, {blockActivationKey} from './BenchEditor';

import type {ArmViewProps} from '../../teaching/ArmView';

function MissingModel({onAvailability}:ArmViewProps) {
  useLayoutEffect(() => onAvailability?.('unavailable'), [onAvailability]);
  return null;
}
// A failed optional module must not unmount the session or its stop button.
const LazyArm = lazy<ComponentType<ArmViewProps>>(() => import('../../teaching/ArmPoseScene').catch(() => ({default:MissingModel})));
function BenchModel(props:ArmViewProps) {
  return <Suspense fallback={<LinearProgress/>}><LazyArm {...props}/></Suspense>;
}

type Binding = {id:string; robot:Pick<Definition, 'definition_id'|'version'>; device:Nuc};
type Props = {layout:Model; scope:string; configured:readonly Binding[]; blocked?:string};
const identity = ({id, device}:Binding) => JSON.stringify([id, device.id, device.revision]);
const label = ({robot, device}:Binding) => 'Heavy ' + (robot.version || '未标版本') + ' · ' + device.name;

// FlexLayout keeps inactive tabs mounted. A different selection or maximized
// group must retire the lease, even if no component unmounts.
function useBenchVisibility(layout:Model) {
  const subscribe = useCallback((notify:() => void) => {
    layout.addChangeListener(notify);
    return () => layout.removeChangeListener(notify);
  }, [layout]);
  const selected = useSyncExternalStore(subscribe, () => {
    const tab = layout.getNodeById('debug-heavy'), max = layout.getMaximizedTabset();
    return tab instanceof TabNode && tab.isSelected() &&
      (!max || tab.getParent() === max || tab.getParent()?.getParent() === max);
  });
  const panel = useRef<HTMLDivElement>(null);
  const [inView, show] = useState(typeof IntersectionObserver === 'undefined');
  useLayoutEffect(() => {
    if (!panel.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => show(entry.isIntersecting && entry.intersectionRatio > 0));
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, []);
  return {panel, visible:selected && inView};
}

const phases:Record<HeavySnapshot['phase'], string> = {
  waiting:'等待申请', reserved:'等待现场确认', starting:'正在使能', active:'台架运行中',
  recovering:'回拉中，禁止执行', stopping:'正在停止，失能未确认',
  disabled:'四轴已确认失能', unconfirmed:'失能未确认，请立即现场核查',
};

function Approval({claim}:{claim:() => void}) {
  const [confirmed, confirm] = useState(false);
  return <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap',px:1.5,py:1,borderRadius:'8px',bgcolor:'#fff5e8'}}>
    <FormControlLabel sx={{m:0,flex:'1 1 268px',gap:1,'& .MuiCheckbox-root':{p:.5}}} control={<Checkbox size="small" checked={confirmed}
      onChange={e => confirm(e.target.checked)}/>} label={<Typography variant="body2">
        我已核对实车、左臂支撑和急停，知悉现场确认后可能立即使能并回拉。
      </Typography>}/>
    <Button disabled={!confirmed} variant="contained" size="small" startIcon={<KeyRound size={16}/>}
      onKeyDown={blockActivationKey} onKeyUp={blockActivationKey}
      onClick={() => {if (confirmed) {confirm(false); claim();}}}>确认申请</Button>
  </Stack>;
}

function BenchStatus({bench, enabled}:{bench:HeavyBench; enabled:boolean}) {
  const {snapshot, phase, error} = bench;
  const waiting = enabled && phase === 'checked' && snapshot?.phase === 'waiting';
  const reserved = enabled && phase === 'leased' && snapshot?.phase === 'reserved';
  const closed = phase === 'closed' && snapshot && snapshot.phase !== 'disabled' && snapshot.phase !== 'waiting';
  const status = phase === 'idle' ? '离线预览'
    : phase === 'checking' ? '正在检查台架…' : phase === 'claiming' ? '正在申请…'
    : phase === 'releasing' ? '正在释放，失能未确认'
    : closed ? error || snapshot.phase === 'unconfirmed' || snapshot.phase === 'stopping'
      ? '连接已关闭，失能未确认，请现场核查' : '台架已被占用，未取得控制权'
    : phase === 'closed' && snapshot?.phase !== 'disabled' ? '连接已关闭'
    : snapshot ? phases[snapshot.phase] : '等待台架状态';
  return <Stack sx={{gap:.75}}>
    <Stack direction="row" sx={{alignItems:'center',flexWrap:'wrap',gap:1.5}}>
      <Typography role="status" variant="subtitle2" sx={{fontWeight:600,fontSize:13,
        color:closed||snapshot?.phase==='unconfirmed'?'error.main':phase==='idle'?'text.secondary':'text.primary'}}>{status}</Typography>
      {reserved && bench.confirmation && <Typography variant="body2">现场核对码　
        <Box component="strong" sx={{userSelect:'all',fontFamily:mono,letterSpacing:1.4,fontSize:16,bgcolor:'#f2edf9',px:1,py:.5,borderRadius:'6px'}}>
          {bench.confirmation.toUpperCase()}
        </Box>
      </Typography>}
      {phase==='leased' && snapshot?.ageMs != null && <Typography variant="caption"
        sx={{color:snapshot.ageMs >= feedbackLifetime?'error.main':'text.secondary'}}>
        {snapshot.ageMs >= feedbackLifetime ? '反馈已过期' : '终端反馈'} · {snapshot.ageMs} ms
      </Typography>}
    </Stack>
    {waiting && bench.canClaim && <Approval key={snapshot.run} claim={bench.claim}/>}
    {reserved && <Alert severity="warning" sx={{py:0}}>
      请现场人员核对设备、支撑和急停，在车载 NUC 台架终端输入核对码。确认后可能立即使能并回拉。
    </Alert>}
    {phase === 'leased' && snapshot?.phase === 'active' && !snapshot.joints &&
      <Typography variant="body2" sx={{color:'#924800'}}>缺少有效的四轴反馈，已禁止执行。</Typography>}
    {snapshot?.message && phase !== 'closed' &&
      <Typography variant="body2" sx={{color:'text.secondary',fontSize:13}}>{snapshot.message.replace(/[a-f\d]{32,}/gi,'…')}</Typography>}
    {error && <Alert severity="error" sx={{py:0}}>{error}</Alert>}
  </Stack>;
}

type SessionProps = Pick<Props,'scope'|'blocked'> & {
  visible:boolean; choices:Binding[]; binding?:Binding; choose:(id:string) => void; removed:boolean;
};
function Session({scope, blocked, visible, choices, binding, choose, removed}:SessionProps) {
  const device = binding?.device;
  const enabled = !!device && visible && !blocked;
  const bench = useHeavyBench(scope, device, enabled);
  const {phase, snapshot} = bench;
  const connected = phase !== 'idle' && phase !== 'closed';
  const leased = phase === 'leased' || phase === 'claiming' || phase === 'releasing';
  // Hiding the dock disposes its service before a final receipt can arrive.
  // Remember that locally without retaining the old snapshot or command.
  const [needsVerification, requireVerification] = useState(false);
  useLayoutEffect(() => {
    if (phase === 'leased' || phase === 'claiming') requireVerification(true);
    if (phase === 'checked' || (phase === 'closed' &&
      (snapshot?.phase === 'disabled' || snapshot?.phase === 'waiting'))) requireVerification(false);
  }, [phase, snapshot?.phase]);
  const feedback = enabled && phase === 'leased' && snapshot && snapshot.joints && snapshot.velocities &&
    snapshot.ageMs != null && snapshot.ageMs < feedbackLifetime ? snapshot : undefined;
  const limits = connected ? snapshot?.limits : undefined;
  // Every transition to live feedback starts a new draft. A previous
  // illustration, a stale sample or another operator's run can never execute.
  const withinTravel = feedback?.joints && quantizeFeedback(feedback.joints, feedback.limits);
  const editorKey = JSON.stringify([enabled, phase, snapshot?.run, snapshot?.phase, limits, !!feedback, !!withinTravel]);
  return <BenchEditor draftKey={editorKey} scene={BenchModel} allowScene={!leased} limits={limits} feedback={feedback}
    execute={enabled && bench.canSend && feedback?.phase === 'active' ? bench.send : undefined}
    stop={enabled && leased && phase !== 'releasing' ? bench.release : undefined} releasing={phase === 'releasing'}>
    <Stack direction="row" sx={{alignItems:'center',gap:1.25,flexWrap:'wrap'}}>
      <TextField size="small" select label="Heavy / 车载 NUC" value={binding ? identity(binding) : ''}
        disabled={connected || !choices.length || !!blocked} onChange={e => choose(e.target.value)}
        sx={{flex:'1 1 220px',minWidth:0,maxWidth:'100%','& .MuiInputBase-root':{fontSize:14}}} slotProps={{select:{displayEmpty:true},inputLabel:{shrink:true}}}>
        <MenuItem value="">{choices.length?'请选择绑定设备':'未绑定 Heavy 设备'}</MenuItem>
        {choices.map(item => <MenuItem key={identity(item)} value={identity(item)}>{label(item)}</MenuItem>)}
      </TextField>
      {device && <Typography variant="caption" sx={{color:'text.secondary',fontFamily:mono,userSelect:'all'}}>
        {device.host}:{device.port}
      </Typography>}
      {!leased && <Button size="small" variant="outlined" startIcon={connected?<Unplug size={16}/>:<Plug size={16}/>}
        disabled={!enabled || (!connected && !bench.canCheck)}
        onClick={() => {if (enabled) (connected ? bench.release : bench.check)();}}>
        {connected ? '断开连接' : '检查台架'}
      </Button>}
    </Stack>
    {blocked ? <Alert severity="warning" sx={{py:0}}>{blocked}</Alert>
      : removed ? <Alert severity="warning" sx={{py:0}}>设备或绑定已变更，请重新选择，并在现场核实失能状态。</Alert>
      : !choices.length && <Typography variant="body2" sx={{color:'text.secondary',fontSize:13}}>
          请在「机器人 → Heavy → 组件 → 车载 NUC」绑定设备。
        </Typography>}
    {phase === 'idle' && needsVerification && <Alert severity="warning" sx={{py:0}}>
      上次控制已中断，失能未确认，请现场核查。
    </Alert>}
    <BenchStatus bench={bench} enabled={enabled}/>
  </BenchEditor>;
}

export default function HeavyBenchPanel({layout, scope, configured, blocked}:Props) {
  const {panel, visible} = useBenchVisibility(layout);
  const choices = configured.filter(({robot}) => robot.definition_id === 'heavy');
  const [chosen, choose] = useState<{scope:string; id:string}>();
  const binding = chosen?.scope === scope ? choices.find(item => identity(item) === chosen.id) : undefined;
  return <Box ref={panel} sx={{containerType:'inline-size',height:'100%',minHeight:0,overflowWrap:'anywhere',
    fontVariantNumeric:'tabular-nums'}}>
    <Session key={JSON.stringify([scope, binding && identity(binding)])} visible={visible} blocked={blocked}
      scope={scope} choices={choices} binding={binding} choose={id => choose({scope,id})} removed={!!chosen?.id && !binding}/>
  </Box>;
}

import {createContext,lazy,Suspense,useContext,useEffect,type ReactNode} from 'react';
import {Alert,Box,Button,LinearProgress,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {Plug,Unplug} from 'lucide-react';
import RobotStatusButton from '../robots/RobotStatusButton';
import type {RobotIssue} from '../robots/robot-issues';
import {useMonitor,type Monitor} from './useMonitor';
import type {DebugTools} from './useDebugTools';
import {type DebugTool,debugTools} from './tools';
import {agentEndpoint} from './registry';
import {offlineEditor} from '../simulation/engine';
const HeavyBenchPanel=lazy(()=>import('./heavy/HeavyBenchPanel'));
const TerminalPanel=lazy(()=>import('./TerminalPanel'));
const ShortcutPanel=lazy(()=>import('./ShortcutPanel'));
const MonitorPanel=lazy(()=>import('./MonitorPanel'));

const MonitorContext=createContext<Monitor|null>(null);
export function useDebugMonitor() {
  const monitor = useContext(MonitorContext);
  if (!monitor) throw Error('Missing DebugProvider');
  return monitor;
}
const DebugContext=createContext<(DebugTools & {benchBlocked:string|undefined})|null>(null);
function Stream({v,children}:{v:DebugTools;children:ReactNode}){
  const monitor=useMonitor(v.capture,v.mapping,v.simulation?'仿真 CAN':v.fromNUC?'NUC 采集':'CAN');
  return <MonitorContext.Provider value={monitor}>{children}</MonitorContext.Provider>;
}
export function DebugProvider({v,children,benchBlocked}:{v:DebugTools;children:ReactNode;benchBlocked:string|undefined}){
  return <DebugContext.Provider value={{...v,benchBlocked}}>
    <Stream v={v}>{children}</Stream>
  </DebugContext.Provider>;
}

export function DebugRobotStatus({issues, unavailable}: {issues: RobotIssue[]; unavailable?: string}) {
  const v = useContext(DebugContext)!;
  const monitor = useDebugMonitor();
  const current = [...issues];
  if (v.status.error && v.ssh) {
    current.push({
      key: 'nuc:' + v.ssh.id, name: v.ssh.robot.definition_id + ' · ' + v.ssh.device.name,
      details: [v.status.error], action: {label: '打开 SSH 终端', run: () => v.open('debug-terminal')},
    });
  }
  if (monitor.state === 'stopped' && monitor.error && v.source && (v.fromNUC || v.simulation)) {
    const source = v.source;
    const idx = current.findIndex(issue => issue.key === source.id);
    if (idx >= 0) {
      const issue = current[idx];
      current[idx] = {...issue, details: [...issue.details, monitor.error]};
    } else if (!v.simulation || !unavailable) {
      current.push({
        key: source.id, name: source.instance || source.name, details: [monitor.error],
        action: {label: '查看 CAN 监视', run: () => v.open('debug-frames')},
      });
    }
  }
  return <RobotStatusButton issues={current} unavailable={unavailable}/>;
}

function Connection({v}:{v:DebugTools}){
  const linking=v.status.phase==='connecting';
  if(!v.device)return null;
  return <>
    <Stack sx={{flex:'1 1 180px',minWidth:0}}>
      <Typography variant="caption" sx={{overflowWrap:'anywhere',userSelect:'all'}}>{agentEndpoint(v.device)}</Typography>
      <Typography role="status" variant="caption" color={v.connected?'success.main':'text.secondary'} sx={{overflowWrap:'anywhere'}}>
        {v.connected?'SSH 已登录 · '+v.device.user:linking?'正在连接…':'SSH 未登录'}
      </Typography>
    </Stack>
    <Button size="small" startIcon={v.connected||linking?<Unplug size={16}/>:<Plug size={16}/>}
      variant={v.connected?'outlined':'contained'} onClick={v.connected||linking?v.disconnect:v.connect}>
      {v.connected?'断开 SSH':linking?'取消连接':'连接 SSH'}
    </Button>
    {v.status.error&&<Alert severity="warning" sx={{flexBasis:'100%',py:0}}>{v.status.error}</Alert>}
  </>;
}

function MonitorDock({v,motors}:{v:DebugTools;motors:boolean}){
  const monitor=useDebugMonitor();
  return <Stack sx={{height:'100%',minHeight:380}}>
    <Stack direction="row" sx={{alignItems:'center',gap:1.25,px:1.5,pt:1.5,flexWrap:'wrap'}}>
      <TextField size="small" select label="数据来源" sx={{width:238,maxWidth:'100%'}}
        value={v.source?.id||''} disabled={monitor.active} onChange={e=>v.selectSource(e.target.value)}>
        {v.inputs.map(s=><MenuItem key={s.id} value={s.id} disabled={v.status.phase!=='offline'&&s.id.startsWith('nuc:')&&s.id!=='nuc:'+v.ssh?.id}>
          {s.name}
        </MenuItem>)}
      </TextField>
      {v.simulation&&!v.readable&&<Typography color="text.secondary" variant="body2">请启动对应的仿真场景</Typography>}
      {v.fromNUC&&(v.sourceMatches?<Connection v={v}/>:<Button disabled={v.connected} onClick={()=>v.selectSource(v.source!.id)}>选择该 NUC</Button>)}
      {!v.fromNUC&&!v.simulation&&<Typography color="text.secondary" variant="body2">选择本地 candump 记录</Typography>}
    </Stack>
    <Box sx={{flex:1,minHeight:0}}>
      <MonitorPanel key={v.scope} v={v} monitor={monitor} motors={motors}/>
    </Box>
  </Stack>;
}
export function DebugPanel({id}:{id:DebugTool}){
  const v=useContext(DebugContext)!;
  const tool=debugTools.find(t=>t.id===id)!;
  return <Stack role="region" aria-label={tool.label+'面板'} sx={{height:'100%',minHeight:0}}>
    <Suspense fallback={<LinearProgress/>}>
      {tool.channel==='bench'
        ? !offlineEditor && <HeavyBenchPanel key={JSON.stringify([v.registry.scope,v.project])}
          scope={v.registry.scope} configured={v.configured} layout={v.layout}
          blocked={v.benchBlocked || v.registry.error || v.registry.bindingError || (v.registry.loading?'正在读取设备…':undefined)}/>
        : <SharedDebugPanel v={v} tool={tool}/>}
    </Suspense>
  </Stack>;
}

function SharedDebugPanel({v,tool}:{v:DebugTools;tool:Exclude<typeof debugTools[number],{channel:'bench'}>}){
  const {id}=tool;
  const {layout, link, fromNUC, sourceMatches, stopShortcut}=v;
  const {stop,stopReplay}=useDebugMonitor();
  useEffect(() => () => {
    // Closing a tab releases its channel. Merely hiding it or changing
    // focus does not interrupt a live capture shared by both views.
    if (layout.getNodeById(id)) return;
    const monitoring = layout.getNodeById('debug-frames') || layout.getNodeById('debug-motors');
    if (!monitoring) {stop(); stopReplay();}
    if (id === 'debug-actions') stopShortcut();
    if (!layout.getNodeById('debug-terminal') && !layout.getNodeById('debug-actions') &&
        !(monitoring && fromNUC && sourceMatches) && link.snapshot().phase !== 'offline') link.disconnect();
  }, [layout,link,id,stop,stopReplay,fromNUC,sourceMatches,stopShortcut]);
  return tool.channel==='monitor'?<MonitorDock v={v} motors={id==='debug-motors'}/>:<>
        <Stack direction="row" sx={{gap:1,px:1.5,py:1.25,alignItems:'center',borderBottom:1,borderColor:'divider',flexWrap:'wrap'}}>
          <TextField label="机器人 / NUC" select size="small" sx={{minWidth:200,maxWidth:'100%'}} disabled={v.status.phase!=='offline'||!v.configured.length}
            value={v.ssh?.id??''} onChange={e=>v.setSSH(e.target.value)}>
            {v.configured.map(s=><MenuItem key={s.id} value={s.id}>{s.robot.definition_id} · {s.device.name}</MenuItem>)}
            {!v.configured.length&&<MenuItem value="">未挂载 NUC</MenuItem>}
          </TextField>
          <Connection v={v}/>
        </Stack>
        <Box key={v.sshScope} sx={{flex:1,minHeight:0,overflow:'auto'}}>
          {!v.connected?<Stack sx={{p:3,height:'100%',boxSizing:'border-box',alignItems:'center',justifyContent:'center'}}>
            <Typography color="text.secondary">{v.device?'连接 '+v.device.name+' 后使用'+tool.label:'在「机器人」中打开目标机器人，在「组件」的模块树中选「车载 NUC」进行绑定。'}</Typography>
          </Stack>:id==='debug-terminal'?<TerminalPanel link={v.link}/>:<ShortcutPanel v={v}/>}
        </Box>
  </>;
}

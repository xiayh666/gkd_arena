import {useEffect, useState, type ReactNode} from 'react';
import {Box, Button, Chip, Divider, IconButton, LinearProgress, Paper, Stack,
  Tooltip, Typography} from '@mui/material';
import {ChevronRight, HardDrive, RefreshCw, Settings, ShieldCheck, Terminal, type LucideIcon} from 'lucide-react';
import {WorkspaceSettings} from '../application/settings';
import {useDownloads} from '../downloads/DownloadGate';
import {formatSize} from '../downloads/library';
import {inspectStorage} from '../downloads/persistence';
import LogLevelSelect from './LogLevelSelect';
import {useServices} from '../ui/Application';
import {useCommand} from '../ui/useCommand';
import {useQuery} from '../ui/useQuery';
import {useSnapshot} from '../ui/useService';

function Section({title, icon:Icon, action, children}: {
  title:string; icon:LucideIcon; action?:ReactNode; children:ReactNode;
}) {
  return <Paper component="section" aria-label={title} variant="outlined"
    sx={{borderRadius:'12px', overflow:'hidden', bgcolor:'#fff'}}>
    <Stack direction="row" sx={{alignItems:'center', gap:1, px:{xs:2, sm:2.5}, minHeight:48,
      bgcolor:'#f7f2fa', color:'primary.main'}}>
      <Icon size={18} aria-hidden/>
      <Typography component="h2" sx={{fontSize:14, fontWeight:600, flex:1}}>{title}</Typography>
      {action}
    </Stack>
    <Stack divider={<Divider/>} sx={{px:{xs:2, sm:2.5}}}>{children}</Stack>
  </Paper>;
}

function Row({title, detail, children}: {title:ReactNode; detail:ReactNode; children?:ReactNode}) {
  return <Stack direction="row" sx={{alignItems:'center', gap:1.5, py:2, flexWrap:'wrap'}}>
    <Box sx={{flex:'1 1 280px', minWidth:0}}>
      <Box sx={{display:'flex', alignItems:'center', flexWrap:'wrap', gap:1, fontSize:15, fontWeight:500}}>{title}</Box>
      <Box sx={{mt:.5, typography:'body2', color:'text.secondary', lineHeight:1.6}}>{detail}</Box>
    </Box>
    {children}
  </Stack>;
}

const statusNames = {granted:'已开启', ordinary:'未开启', unsupported:'当前浏览器不支持', unknown:'状态未知'};
function StorageSettings({openResources}:{openResources:() => void}) {
  const library = useDownloads();
  const {data, loading, reload, update} = useQuery('browser-storage', () => inspectStorage);
  const {busy, submit} = useCommand();
  const [message, setMessage] = useState('');
  const granted = data?.status === 'granted' || (data?.status === 'ordinary' && library.persistent);
  useEffect(() => {
    const refresh = () => { if (!busy) reload(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [busy, reload]);
  const request = () => {
    void submit(library.persist, {
      success: enabled => {
        update(previous => ({...previous, status:enabled ? 'granted' : 'ordinary'}));
        setMessage(enabled ? '' : '浏览器未授予权限。请检查站点权限后再试。');
      },
      failure: () => setMessage('浏览器无法完成申请。请检查站点权限后再试。'),
    });
  };
  const hint = granted ? '浏览器会优先保留本站数据。你仍可在浏览器的站点设置中管理或清除数据。'
    : data?.status === 'unsupported' ? '此浏览器未提供持久存储接口。磁盘空间不足时，已下载的资源可能被清理。'
    : data?.status === 'unknown' ? '无法确认浏览器是否已为本站开启持久存储。'
    : data && !data.canRequest ? '此浏览器只能查询持久存储状态。请在浏览器的站点设置中管理权限。'
    : '磁盘空间不足时，浏览器可能清理已下载的模型和场景。开启后可减少重复下载。';
  const usage = data?.usage, quota = data?.quota;
  return <Section title="浏览器存储" icon={HardDrive} action={
    <Tooltip title="刷新存储状态"><span><IconButton aria-label="刷新存储状态" size="small"
      disabled={busy || loading} onClick={reload}><RefreshCw size={16}/></IconButton></span></Tooltip>}>
    <Row title={<>持久存储<Chip size="small" color={granted ? 'success' : 'default'}
      label={granted ? statusNames.granted : data ? statusNames[data.status] : '正在检查'}
      sx={{fontSize:12, height:22, borderRadius:'6px'}}/></>}
      detail={<>{hint}{!granted && message && <Box role="status" sx={{mt:.5, color:'warning.dark'}}>{message}</Box>}</>}>
      {data?.canRequest && !granted && <Button variant="contained" disableElevation onClick={request}
        disabled={busy || loading} startIcon={<ShieldCheck size={17}/>}>
        {busy ? '正在申请' : message ? '重新申请' : '申请持久存储'}
      </Button>}
    </Row>
    <Row title="本站存储用量" detail={usage === undefined
      ? loading ? '正在读取浏览器估算值' : '浏览器未提供用量估算'
      : <>
        {quota !== undefined && <LinearProgress aria-label="本站存储用量" variant="determinate"
          value={Math.min(100, 100 * usage / quota)} sx={{my:1, height:5, borderRadius:'4px', bgcolor:'#ede7f6'}}/>}
        约 {formatSize(usage)}{quota !== undefined && ' / ' + formatSize(quota)}，包含模型、场景及其他站点数据。
      </>}>
      <Button onClick={openResources} endIcon={<ChevronRight size={16}/>}>管理本机资源</Button>
    </Row>
  </Section>;
}

function ConsoleSettings() {
  const app = useServices();
  const settings = app.read(WorkspaceSettings);
  const level = useSnapshot(app, settings.changes, settings.logLevel());
  return <Section title="仿真控制台" icon={Terminal}>
    <Row title="日志级别" detail="电控输出所选级别及以上的消息。在控制台调整后，这里也会更新。">
      <LogLevelSelect level={level} change={value => app.dispatch(settings.setLogLevel(value))}/>
    </Row>
  </Section>;
}

export default function SettingsPage({workspace, openResources}: {
  workspace:boolean; openResources:() => void;
}) {
  return <Box sx={{display:'flex', height:'100dvh', bgcolor:'background.default'}}>
    <Box component="main" sx={{flex:1, minWidth:0, overflowY:'auto',
      '& .MuiButton-root':{borderRadius:'8px', px:1.5}}}>
      <Stack direction="row" sx={{alignItems:'center', gap:1.25, minHeight:64,
        px:{xs:2, md:3}, borderBottom:1, borderColor:'divider'}}>
        <Settings size={22} aria-hidden/>
        <Typography variant="h6" component="h1">设置</Typography>
      </Stack>
      <Stack spacing={2} sx={{maxWidth:850, mx:'auto', p:{xs:1.5, sm:3, lg:4}}}>
        <Typography variant="body2" color="text.secondary">设置仅对当前浏览器生效。</Typography>
        <StorageSettings openResources={openResources}/>
        {workspace && <ConsoleSettings/>}
      </Stack>
    </Box>
  </Box>;
}

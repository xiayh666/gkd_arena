import * as Effect from 'effect/Effect';
import {useId, useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {Alert, Box, Button, Chip, LinearProgress, Stack, Tab, Tabs, Typography} from '@mui/material';
import {Bot, Check, Cpu, Download, FlaskConical, HardDrive, Library, Map, Server} from 'lucide-react';
import {canDownload, useAccount} from '../accounts/account';
import {ResourceLibrary} from '../accounts/ResourceLibrary';
import {useService} from '../ui/useService';
import {DownloadCenter, ResourceContent, ResourceFilters, ResourceList} from './DownloadCenter';
import {busy, HostInstaller, initialInstallation, installerLayer, localInstaller, needed} from './installer';
import {formatSize} from './library';

type Location = 'local' | 'library' | 'server';

export default function ResourceCenter() {
  const {search, hash} = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const account = useAccount();
  const title = useId();
  const server = !account && localInstaller(window.location.hostname);
  const tabs = account ? canDownload(account.user) : server;
  const library = account && (!tabs || params.get('tab') === 'library' ||
    (!params.has('tab') && account.user.access === 'download'));
  const selected: Location = library ? 'library' : server && params.get('target') === 'server' ? 'server' : 'local';
  function select(value: Location) {
    const next = new URLSearchParams(params);
    if (account) next.set('tab', value);
    else if (value === 'server') next.set('target', value);
    else next.delete('target');
    void navigate({search:next.toString(), hash});
  }

  // Keep the location tabs mounted across changes so the focused tab stays
  // available to keyboard users. Each view supplies its own refresh action.
  return <Box component="section" aria-labelledby={title} sx={{
    containerType:'inline-size', minWidth:0, display:'grid', gridTemplateColumns:'minmax(0, 1fr) auto',
    rowGap:2, alignItems:'center', overflowWrap:'anywhere',
    '& .MuiButton-root':{borderRadius:'8px', px:1.5, fontWeight:500},
    '& .MuiOutlinedInput-root, & .MuiChip-root':{borderRadius:'8px'},
    '& .MuiAlert-root':{borderRadius:'12px', flexWrap:'wrap', px:1.5},
    '& .MuiAlert-message':{minWidth:0, flex:'1 1 126px'},
    '& .MuiAlert-action':{mr:0, pl:.5},
    '& .MuiLinearProgress-root':{borderRadius:'4px'},
  }}>
    <Typography id={title} component="h2" sx={{fontSize:20, fontWeight:500, lineHeight:'32px'}}>
      资源中心
    </Typography>
    {tabs && <Tabs aria-label="资源位置" value={selected} onChange={(_, value: Location) => select(value)}
      sx={{gridColumn:'1 / -1', minHeight:42, borderBottom:'1px solid #e8e9ed',
        '& .MuiTab-root':{minWidth:0, minHeight:42, px:2, py:1, borderRadius:'8px 8px 0 0', fontWeight:500},
        '& .MuiTab-root:hover':{bgcolor:'action.hover'},
        '& .MuiTab-root.Mui-focusVisible':{outline:'2px solid', outlineColor:'primary.main', outlineOffset:-2},
        '@container (max-width: 320px)':{'& .MuiTab-root':{flex:1, px:.5}},
      }}>
      <Tab value="local" label="本机资源" iconPosition="start" icon={<HardDrive size={17}/>}/>
      {server
        ? <Tab value="server" label="仿真服务" iconPosition="start" icon={<Server size={17}/>}/>
        : <Tab value="library" label="资源库" iconPosition="start" icon={<Library size={17}/>}/>}
    </Tabs>}
    {selected === 'library' ? <ResourceLibrary/> : selected === 'server' ? <ServerResources/> : <DownloadCenter/>}
  </Box>;
}

const installationChanges = Effect.map(HostInstaller, owner => owner.changes);
function ServerResources() {
  const [filter, setFilter] = useState('全部');
  const [query, setQuery] = useState('');
  const {state, dispatch} = useService(installerLayer, installationChanges, initialInstallation);
  const {catalog, error} = state;
  const refresh = () => dispatch(Effect.flatMap(HostInstaller, owner => owner.refresh));
  const install = (ids: string[]) => dispatch(Effect.flatMap(HostInstaller, owner => owner.install(ids)));
  const packs = catalog?.packages ?? [];
  const pending = packs.filter(needed);
  const required = packs.filter(p => catalog?.required?.includes(p.id) && p.state !== 'installed');
  const active = packs.filter(busy);
  const installed = packs.filter(p => p.state === 'installed').length;
  const remaining = pending.reduce((n, p) => n + p.total - p.done, 0);
  const visible = packs.filter(p => (filter === '全部' || filter === p.category ||
    (filter === '未安装' && p.state !== 'installed') || (filter === '已安装' && p.state === 'installed')) &&
    (p.name + ' ' + p.version).toLowerCase().includes(query.trim().toLowerCase()));
  const disabled = state.busy || !catalog?.configured;
  return <ResourceContent refreshLabel="刷新安装状态" refresh={refresh}>
    {error && <Alert severity="error" action={<Button onClick={refresh}>重试</Button>}>{error}</Alert>}
    {catalog && !catalog.configured && <Alert severity="info">
      仿真主机已安装的资源可离线使用。下载前请在部署环境中设置 ARENA_RESOURCE_URL。
    </Alert>}
    {!catalog && !error && <><Typography>正在校验本地资源…</Typography><LinearProgress/></>}
    {catalog && <>
      {required.length > 0 && <Alert severity="info" action={
        <Button disabled={disabled || !required.some(needed)} onClick={() => install(required.filter(needed).map(p => p.id))}>
          一键补齐
        </Button>
      }>
        仿真启动依赖 · {required.map(p => p.name + ' ' + p.version).join('、')}。下载完成后服务自动启动。
      </Alert>}
      <Stack direction="row" sx={{alignItems:'center', gap:1.5, flexWrap:'wrap'}}>
        <Box sx={{flex:'1 1 240px', minWidth:0}}>
          <Typography sx={{fontSize:15, fontWeight:500}}>仿真主机已安装 {installed} / {packs.length} 个资源包</Typography>
          <Typography variant="body2" color="text.secondary" sx={{mt:.25}}>
            {active.length ? active.length + ' 个任务进行中' : pending.length ? '还需下载 ' + formatSize(remaining) : '全部资源已就绪'}
          </Typography>
        </Box>
        <Button variant="outlined" startIcon={<Download size={17}/>} disabled={disabled || !pending.length}
          onClick={() => install(pending.map(p => p.id))}>下载全部缺失资源</Button>
      </Stack>
      {active.length > 0 && <LinearProgress aria-label="仿真主机安装进度" variant="determinate"
        value={100 * active.reduce((n, p) => n + p.done, 0) / active.reduce((n, p) => n + p.total, 0)}/>}
      <ResourceFilters label="搜索资源包" placeholder="搜索名称或版本" query={query} setQuery={setQuery}
        filters={['全部', ...new Set(packs.map(p => p.category)), '未安装', '已安装']} filter={filter} setFilter={setFilter}/>
      <ResourceList>
        {visible.map(p => {
          const Icon = p.category === '机器人' ? Bot : p.category === '设备' ? Cpu : p.category === '场地' ? Map : FlaskConical;
          const deps = p.requires.map(id => packs.find(r => r.id === id)?.name).join('、');
          return <Box key={p.id} component="article" sx={{px:2, py:1.5}}>
            <Stack direction="row" sx={{gap:1.5, alignItems:'center', flexWrap:'wrap'}}>
              <Box sx={{display:'flex', color:'text.secondary'}}><Icon size={20}/></Box>
              <Box sx={{flex:'1 1 150px', minWidth:0}}>
                <Typography sx={{fontSize:15, fontWeight:500}}>{p.name} · v{p.version}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {p.category} · {formatSize(p.total)}{deps && ' · 依赖 ' + deps}
                </Typography>
              </Box>
              <Box sx={{ml:'auto'}}>
                {p.state === 'installed'
                  ? <Chip size="small" icon={<Check size={16}/>} label="已安装" color="success" variant="outlined"/>
                  : busy(p)
                    ? <Typography variant="body2">{p.state === 'queued' ? '等待下载' : '下载中'} · {Math.floor(p.done * 100 / p.total)}%</Typography>
                    : <Button size="small" variant="outlined" disabled={disabled} startIcon={<Download size={17}/>}
                      onClick={() => install([p.id])}>
                      {p.state === 'failed' ? '重试' : p.state === 'incomplete' ? '补齐依赖' : p.done ? '继续下载' : '下载'}
                    </Button>}
              </Box>
            </Stack>
            {busy(p) && <LinearProgress sx={{mt:1.5}} variant="determinate" value={p.done * 100 / p.total}/>}
            {p.error && <Alert sx={{mt:1}} severity="error">{p.error}</Alert>}
          </Box>;
        })}
        {!visible.length && <Typography color="text.secondary" sx={{textAlign:'center', py:5}}>没有匹配的资源包</Typography>}
      </ResourceList>
    </>}
  </ResourceContent>;
}

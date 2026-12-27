import {useEffect, useState, type ReactNode} from 'react';
import {
  Alert, Box, Button, ButtonBase, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, IconButton, InputAdornment, LinearProgress, Paper, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import {
  Bot, CheckCircle2, ChevronDown, ChevronRight, Cpu, Download, FlaskConical,
  Map, PackageOpen, RefreshCw, Search, ShieldCheck, Trash2, X,
} from 'lucide-react';
import {useServices} from '../ui/Application';
import {useCommand} from '../ui/useCommand';
import {bytes, formatSize, unique, type Asset, type DownloadPort, type Pack} from './library';
import {FileRow, fileTitle, itemStatus, useDownloads} from './DownloadGate';
import {TransferRoute} from './PeerTransfer';

const icons: Record<string, typeof Bot> = {机器人:Bot, 设备:Cpu, 场地:Map, 实验:FlaskConical};

function iconButton(title: string, icon: ReactNode, action: () => void) {
  return <Tooltip title={title}><IconButton size="small" aria-label={title} onClick={action}>{icon}</IconButton></Tooltip>;
}

// ResourceCenter owns the section heading and tabs. Each location contributes
// the controls beside the heading and the content below the tabs.
export function ResourceContent({refreshLabel, refresh, status, children}: {
  refreshLabel: string; refresh: () => void; status?: ReactNode; children: ReactNode;
}) {
  return <>
    <Stack direction="row" sx={{gridRow:1, gridColumn:2, gap:1, alignItems:'center'}}>
      {status}
      {iconButton(refreshLabel, <RefreshCw size={18}/>, refresh)}
    </Stack>
    <Stack sx={{gridColumn:'1 / -1', minWidth:0, gap:2}}>{children}</Stack>
  </>;
}

export function ResourceFilters({label, placeholder, query, setQuery, filters, filter, setFilter}: {
  label: string; placeholder?: string; query: string; setQuery: (value: string) => void;
  filters: string[]; filter: string; setFilter: (value: string) => void;
}) {
  return <Stack direction="row" sx={{gap:1.5, alignItems:'center', flexWrap:'wrap'}}>
    <TextField type="search" placeholder={placeholder ?? label} value={query} onChange={e => setQuery(e.target.value)}
      size="small" sx={{flex:'1 1 230px', minWidth:0, '& .MuiInputBase-root':{fontSize:14, bgcolor:'#fff'}}}
      slotProps={{htmlInput:{'aria-label':label}, input:{startAdornment:<InputAdornment position="start">
        <Search size={17}/>
      </InputAdornment>}}}/>
    <Stack direction="row" sx={{flexWrap:'wrap', maxWidth:'100%', gap:.75}}>
      {filters.map(value => <Chip size="small" key={value} label={value || '全部'} aria-pressed={filter === value}
        onClick={() => setFilter(value)} variant="outlined"
        sx={{height:30, maxWidth:'100%', borderColor:'#dadce0', '& .MuiChip-label':{px:1.25},
          ...(filter === value ? {bgcolor:'#f4f1fb', color:'primary.main', borderColor:'#d9cfea', fontWeight:500} : {})}}/>)}
    </Stack>
  </Stack>;
}

export function ResourceList({children}: {children: ReactNode}) {
  return <Paper variant="outlined" sx={{bgcolor:'#fff', borderColor:'#e8e9ed', borderRadius:'12px',
    overflow:'hidden', '& > * + *':{borderTop:'1px solid #eceef1'}}}>{children}</Paper>;
}

function PackageRow({library, pack, files, details, remove}: {
  library: DownloadPort; pack: Pack; files: Asset[]; details: boolean; remove: (items: Asset[]) => void;
}) {
  const [expanded, setExpanded] = useState(details);
  const missing = library.missing(files);
  const installed = files.filter(f => itemStatus(f, library).installed);
  const running = missing.filter(f => itemStatus(f, library).running);
  const speed = running.reduce((sum, file) => sum + (library.jobs.get(file.sha256)?.speed ?? 0), 0);
  const failed = missing.some(f => library.jobs.get(f.sha256)?.error);
  const total = bytes(files);
  const done = bytes(installed) + running.reduce((n, f) => n + (library.jobs.get(f.sha256)?.done ?? 0), 0);
  const Icon = icons[pack.category] ?? PackageOpen;
  useEffect(() => { if (failed) setExpanded(true); }, [failed]);
  return <Box component="article">
    <Stack direction="row" sx={{flexWrap:'wrap', gap:1, alignItems:'center', px:2, py:1.25}}>
      <ButtonBase aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        sx={{gap:1.5, flex:'1 1 230px', minWidth:0, textAlign:'left', borderRadius:'8px', py:.25,
          '&:hover':{bgcolor:'action.hover'}, '&.Mui-focusVisible':{outline:'2px solid', outlineColor:'primary.main'}}}>
        <Box component="span" sx={{display:'grid', color:'text.secondary'}}><Icon size={20}/></Box>
        <Box component="span" sx={{flex:1, minWidth:0, overflowWrap:'anywhere'}}>
          <Typography component="span" sx={{display:'block', fontSize:15, fontWeight:500}}>
            {pack.name} <Typography component="span" variant="body2" color="text.secondary">v{pack.version}</Typography>
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary">
            {running.length ? formatSize(done) + ' / ' + formatSize(total) + (speed ? ' · ' + formatSize(speed) + '/s' : '') :
              installed.length + ' / ' + files.length + ' 项已下载 · ' + formatSize(total)}
          </Typography>
        </Box>
        {expanded ? <ChevronDown size={18}/> : <ChevronRight size={18}/>}
      </ButtonBase>
      <Stack direction="row" sx={{ml:'auto', alignItems:'center', flexWrap:'wrap', gap:1, justifyContent:'flex-end'}}>
        {!!installed.length && !running.length && iconButton('移除本机资源', <Trash2 size={17}/>, () => remove(installed))}
        {!missing.length ? <Chip size="small" color="success" variant="outlined" icon={<CheckCircle2 size={15}/>} label="已下载"/> :
          running.length ? <Button size="small" onClick={() => library.cancel(running)} startIcon={<X size={16}/>}>取消下载</Button> :
          <Button size="small" variant="outlined" disabled={!!library.error} startIcon={<Download size={16}/>}
            onClick={() => library.enqueue(missing)}>{failed ? '重试' : '下载'} {formatSize(bytes(missing))}</Button>}
      </Stack>
    </Stack>
    {!!running.length && <LinearProgress aria-label={pack.name + ' 下载进度'} variant="determinate" value={100 * done / Math.max(1, total)}/>}
    <Collapse in={expanded} unmountOnExit>
      <Divider sx={{borderColor:'#eceef1'}}/>
      <Box sx={{pl:6, pr:2, py:.25, '@container (max-width: 420px)':{pl:2}}}>
        {files.map(file => {
          const {installed, running, job} = itemStatus(file, library);
          const name = fileTitle(file, library);
          const title = (job?.error ? '重试 ' : '下载 ') + name;
          return <FileRow key={file.sha256} file={file} action={installed ?
            iconButton('移除 ' + name, <Trash2 size={17}/>, () => remove([file])) : running ?
              iconButton('取消 ' + name, <X size={18}/>, () => library.cancel([file])) :
              <Tooltip title={title}><span><IconButton size="small" disabled={!!library.error}
                aria-label={title} onClick={() => library.enqueue([file])}><Download size={18}/></IconButton></span></Tooltip>}/>;
        })}
      </Box>
    </Collapse>
  </Box>;
}

export function DownloadCenter() {
  const library = useDownloads();
  const [filter, setFilter] = useState('全部');
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState<Asset[]>([]);
  const [problem, setProblem] = useState('');
  const app = useServices();
  const removal = useCommand();
  useEffect(() => app.observe(library.persisted, {success:() => {}, failure:() => {}}), [app, library]);
  const refresh = () => app.dispatch(library.scan);
  const remove = () => removal.submit(library.discard(removing), {
    success: () => setProblem(''),
    failure: () => setProblem('移除失败，请检查浏览器存储设置。'),
    settled: () => setRemoving([]),
  });
  const all = unique(library.packs.flatMap(pack => pack.files));
  const present = all.filter(file => itemStatus(file, library).installed);
  const active = all.filter(file => itemStatus(file, library).running);
  const term = query.trim().toLowerCase();
  const groups = library.packs.map(pack => {
    const groupMatch = [pack.category, pack.name, pack.version].join(' ').toLowerCase().includes(term);
    const files = unique(pack.files).filter(file => {
      const state = itemStatus(file, library);
      const visible = filter === '全部' || (filter === '已下载' && state.installed) ||
        (filter === '待下载' && !state.installed) || (filter === '任务' && state.job) || filter === pack.category;
      return visible && (groupMatch || fileTitle(file, library).toLowerCase().includes(term));
    });
    return {pack, files, details:!groupMatch || filter === '任务'};
  }).filter(group => group.files.length);

  return <ResourceContent refreshLabel="重新检查本机资源" refresh={refresh}>
    {library.error && <Alert severity="error" action={<Button onClick={refresh}>重试</Button>}>{library.error}</Alert>}
    {problem && <Alert severity="error" onClose={() => setProblem('')}>{problem}</Alert>}
    <Stack direction="row" sx={{gap:1, flexWrap:'wrap', alignItems:'center'}}>
      <Box sx={{flex:'1 1 240px', minWidth:0}}>
        <Stack direction="row" sx={{alignItems:'baseline', flexWrap:'wrap', columnGap:1}}>
          <Typography sx={{fontSize:15, fontWeight:500}}>
            已下载 {present.length} 项 · {formatSize(bytes(present))}{active.length ? ' · ' + active.length + ' 项进行中' : ''}
          </Typography>
          {active.some(file => library.jobs.get(file.sha256)?.state === 'downloading') && <TransferRoute/>}
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{mt:.25}}>保存在当前浏览器，所有项目共享。</Typography>
      </Box>
      {library.persistent && <Chip size="small" icon={<ShieldCheck size={15}/>} label="已启用持久存储" variant="outlined"/>}
    </Stack>
    <ResourceFilters label="搜索资源" placeholder="搜索资源、型号或版本" query={query} setQuery={setQuery}
      filters={['全部', ...new Set(library.packs.map(p => p.category)), '已下载', '待下载', '任务']}
      filter={filter} setFilter={setFilter}/>
    {library.checking ? <LinearProgress aria-label="检查本机资源"/> :
      <ResourceList>
        {groups.map(({pack, files, details}) => <PackageRow key={pack.id + ':' + details} library={library}
          pack={pack} files={files} details={details} remove={setRemoving}/>)}
        {!groups.length && <Typography sx={{py:5, textAlign:'center'}} color="text.secondary">
          {filter === '任务' ? '暂无下载任务' : '没有符合条件的资源'}</Typography>}
      </ResourceList>}
    <Dialog open={!!removing.length} onClose={() => { if (!removal.busy) setRemoving([]); }} aria-labelledby="remove-local-assets"
      slotProps={{paper:{sx:{borderRadius:'12px', bgcolor:'#fff', '& button':{borderRadius:'8px'}}}}}>
      <DialogTitle id="remove-local-assets">移除本机资源？</DialogTitle>
      <DialogContent>将释放 {formatSize(bytes(removing))}。使用这些资源的项目需要重新下载，服务器文件和项目数据都会保留。</DialogContent>
      <DialogActions sx={{px:3, pb:2}}>
        <Button disabled={removal.busy} onClick={() => setRemoving([])}>取消</Button>
        <Button disabled={removal.busy} color="error" onClick={() => void remove()}>移除</Button>
      </DialogActions>
    </Dialog>
  </ResourceContent>;
}

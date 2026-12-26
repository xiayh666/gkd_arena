import {useServices} from '../ui/Application';
import {useTaskSlot} from '../ui/useTaskSlot';
import {useEffect, useState, type ReactNode} from 'react';
import {
  Alert, Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, IconButton, InputAdornment, LinearProgress, Paper, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import {
  Bot, CheckCircle2, ChevronDown, ChevronRight, Cpu, Download, FlaskConical, HardDrive,
  Map, PackageOpen, RefreshCw, Search, Server, ShieldCheck, Trash2, X,
} from 'lucide-react';
import {bytes, formatSize, unique, type Asset, type Pack} from './library';
import {FileRow, fileTitle, itemStatus, useDownloads} from './DownloadGate';

const icons: Record<string, typeof Bot> = {机器人:Bot, 设备:Cpu, 场地:Map, 实验:FlaskConical};

function iconButton(title: string, icon: ReactNode, action: () => void) {
  return <Tooltip title={title}><IconButton size="small" aria-label={title} onClick={action}>{icon}</IconButton></Tooltip>;
}

function PackageRow({pack, files, details, remove}: {
  pack: Pack; files: Asset[]; details: boolean; remove: (items: Asset[]) => void;
}) {
  const library = useDownloads();
  const [expanded, setExpanded] = useState(details);
  const missing = library.missing(files);
  const installed = files.filter(f => itemStatus(f, library).installed);
  const running = missing.filter(f => itemStatus(f, library).running);
  const speed=running.reduce((sum,file)=>sum+(itemStatus(file, library).job?.speed??0),0);
  const failed = missing.filter(f => itemStatus(f, library).job?.error);
  const total = bytes(files);
  const done = bytes(installed) + running.reduce((n, f) => n + (itemStatus(f, library).job?.done ?? 0), 0);
  const Icon = icons[pack.category] ?? PackageOpen;
  const open = expanded || failed.length>0;
  return <Paper variant="outlined" sx={{borderRadius:'12px',overflow:'hidden',bgcolor:'background.paper',borderColor:open?'#c8bddc':'divider'}}>
    <Box sx={{display:'flex',flexWrap:'wrap',gap:1,alignItems:'center',px:2,py:1.5}}>
      <Box component="button" aria-expanded={open} onClick={()=>setExpanded(!expanded)}
        sx={{display:'flex',alignItems:'center',gap:1.5,flex:'1 1 230px',textAlign:'left',border:0,p:0,
          bgcolor:'transparent',color:'text.primary',cursor:'pointer',borderRadius:'8px',
          '&:hover':{bgcolor:'action.hover'},'&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}}}>
        <Box sx={{display:'grid',placeItems:'center',width:42,height:42,flexShrink:0,
          borderRadius:'8px',bgcolor:'primary.light',color:'primary.main'}}><Icon size={22}/></Box>
        <Box component="span" sx={{flex:1,minWidth:0}}>
          <Typography component="span" sx={{display:'block',fontWeight:600}}>
            {pack.name} <Typography component="span" variant="body2" color="text.secondary">v{pack.version}</Typography>
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary">
            {running.length ? formatSize(done)+' / '+formatSize(total)+(speed?' · '+formatSize(speed)+'/s':'') :
              installed.length+' / '+files.length+' 项已下载 · '+formatSize(total)}
          </Typography>
        </Box>
        {open ? <ChevronDown size={18}/> : <ChevronRight size={18}/>}
      </Box>
      <Stack direction="row" sx={{ml:'auto',alignItems:'center',gap:1,justifyContent:'flex-end',minWidth:164}}>
        {installed.length>0 && !running.length && iconButton('移除本机资源', <Trash2 size={17}/>, ()=>remove(installed))}
        {!missing.length ? <Chip size="small" color="success" variant="outlined" icon={<CheckCircle2 size={15}/>} label="已下载"/> :
          running.length ? <Button onClick={()=>library.cancel(running)} startIcon={<X size={16}/>}>取消下载</Button> :
          <Button size="small" variant="outlined" disabled={!!library.error} startIcon={<Download size={16}/>}
            onClick={()=>library.enqueue(missing)}>{failed.length?'重试':'下载'} {formatSize(bytes(missing))}</Button>}
      </Stack>
    </Box>
    {running.length>0 && <LinearProgress variant="determinate" value={100*done/Math.max(1,total)}/>}
    <Collapse in={open} unmountOnExit>
      <Divider/>
      <Box sx={{px:2.5,py:0.5}}>
        {files.map(file=>{
          const {installed, running} = itemStatus(file, library);
          const name = fileTitle(file, library);
          return <FileRow key={file.sha256} file={file} action={installed ?
            iconButton('移除 '+name, <Trash2 size={17}/>, ()=>remove([file])) : running ?
              iconButton('取消 '+name, <X size={18}/>, ()=>library.cancel([file])) :
              <Tooltip title={'下载 '+name}><span><IconButton size="small" disabled={!!library.error}
                aria-label={'下载 '+name} onClick={()=>library.enqueue([file])}><Download size={18}/></IconButton></span></Tooltip>}/>;
        })}
      </Box>
    </Collapse>
  </Paper>;
}

export function DownloadCenter({navigation, openServer, switcher}: {navigation: ReactNode; openServer?: () => void; switcher?: ReactNode}) {
  const library = useDownloads();
  const [filter, setFilter] = useState('全部');
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState<Asset[]>([]);
  const [persistent, setPersistent] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const app = useServices();
  const persistence = useTaskSlot();
  const removal = useTaskSlot();
  useEffect(() => {
    return app.observe(library.persisted, {
      success: setPersistent, failure: () => {},
    });
  }, [app, library]);
  const keep = () => persistence.start(library.persist, {
    success(granted) {
      setPersistent(granted);
      if (!granted) setNotice('浏览器未授予持久存储权限，磁盘空间不足时可能清理本机资源。');
    },
    failure: () => setNotice('当前浏览器无法申请持久存储。'),
  });
  const remove = () => removal.start(library.discard(removing), {
    success: () => setProblem(''),
    failure: () => setProblem('移除失败，请检查浏览器存储设置。'),
    settled: () => setRemoving([]),
  });
  const all = unique(library.packs.flatMap(pack=>pack.files));
  const present = all.filter(file=>itemStatus(file, library).installed);
  const active = all.filter(file=>itemStatus(file, library).running);
  const term = query.trim().toLowerCase();
  const groups = library.packs.map(pack=>{
    const groupMatch = [pack.category, pack.name, pack.version].join(' ').toLowerCase().includes(term);
    const files = unique(pack.files).filter(file=>{
      const state = itemStatus(file, library);
      const visible = filter==='全部' || (filter==='已下载' && state.installed) ||
        (filter==='待下载' && !state.installed) || (filter==='任务' && state.job) || filter===pack.category;
      return visible && (groupMatch || fileTitle(file, library).toLowerCase().includes(term));
    });
    return {pack,files,details:!groupMatch || filter==='任务'};
  }).filter(group=>group.files.length);

  return <Box sx={{display:'flex',height:'100dvh',bgcolor:'background.default'}}>
    {navigation}
    <Box component="main" sx={{flex:1,minWidth:0,overflowY:'auto','& .MuiButton-root':{borderRadius:'8px'}}}>
      <Stack direction="row" sx={{gap:1,alignItems:'center',px:{xs:2,md:3},minHeight:64,borderBottom:1,borderColor:'divider'}}>
        <HardDrive size={22}/><Typography variant="h6" component="h1" sx={{flex:1}}>下载中心</Typography>
        {openServer && <Button size="small" startIcon={<Server size={17}/>} onClick={openServer}>仿真服务</Button>}
        {iconButton('重新检查本机资源', <RefreshCw size={18}/>, ()=>app.dispatch(library.scan))}
      </Stack>
      <Stack spacing={2.5} sx={{maxWidth:1040,mx:'auto',p:{xs:2,md:4}}}>
        {switcher}
        {library.error && <Alert severity="error">{library.error}</Alert>}
        {problem && <Alert severity="error" onClose={()=>setProblem('')}>{problem}</Alert>}
        {notice && <Alert severity="info" onClose={()=>setNotice('')}>{notice}</Alert>}
        <Paper elevation={0} sx={{p:2.5,bgcolor:'#f1ecf8',borderRadius:'12px'}}>
          <Stack direction={{xs:'column',sm:'row'}} sx={{gap:1.5,alignItems:{sm:'center'}}}>
            <Box sx={{flex:1}}>
              <Typography variant="h6" sx={{fontWeight:600}}>本机资源 · {formatSize(bytes(present))}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{mt:0.5}}>
                已下载 {present.length} 项{active.length?' · '+active.length+' 项进行中':''}。保存在当前浏览器，所有项目共享。
              </Typography>
            </Box>
            {persistent ? <Chip icon={<ShieldCheck size={16}/>} label="已启用持久存储" variant="outlined"/> :
              typeof library.persistence?.persist==='function' &&
              <Button variant="outlined" onClick={()=>void keep()} startIcon={<ShieldCheck size={18}/>}>申请持久存储</Button>}
          </Stack>
        </Paper>
        <Stack direction={{xs:'column',md:'row'}} sx={{gap:1.5,alignItems:{md:'center'}}}>
          <TextField type="search" placeholder="搜索资源、型号或版本" value={query} onChange={e=>setQuery(e.target.value)}
            size="small" sx={{flex:1,minWidth:190,'& .MuiOutlinedInput-root':{borderRadius:'8px'}}}
            slotProps={{htmlInput:{'aria-label':'搜索资源'},input:{startAdornment:<InputAdornment position="start"><Search size={18}/></InputAdornment>}}}/>
          <Stack direction="row" sx={{flexWrap:'wrap',gap:0.75}}>
            {['全部',...new Set(library.packs.map(p=>p.category)),'已下载','待下载','任务'].map(label=>
              <Chip size="small" key={label} label={label} aria-pressed={filter===label}
                onClick={()=>setFilter(label)} variant={filter===label?'filled':'outlined'}
                sx={{borderRadius:'8px',...(filter===label?{bgcolor:'primary.light',color:'primary.dark'}:{})}}/>)}
          </Stack>
        </Stack>
        {library.checking ? <LinearProgress/> :
          <Stack spacing={1.25}>
            {groups.map(({pack,files,details})=><PackageRow key={pack.id+':'+details} pack={pack}
              files={files} details={details} remove={setRemoving}/>)}
            {!groups.length && <Typography sx={{py:6,textAlign:'center'}} color="text.secondary">
              {filter==='任务'?'暂无下载任务':'没有符合条件的资源'}</Typography>}
          </Stack>}
      </Stack>
    </Box>
    <Dialog open={!!removing.length} onClose={()=>setRemoving([])} aria-labelledby="remove-local-assets"
      slotProps={{paper:{sx:{borderRadius:'12px','& button':{borderRadius:'8px'}}}}}>
      <DialogTitle id="remove-local-assets">移除本机资源？</DialogTitle>
      <DialogContent>将释放 {formatSize(bytes(removing))}。使用这些资源的项目需要重新下载，服务器文件和项目数据都会保留。</DialogContent>
      <DialogActions sx={{px:3,pb:2}}>
        <Button onClick={()=>setRemoving([])}>取消</Button>
        <Button color="error" onClick={()=>void remove()}>移除</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}

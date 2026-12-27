import {useState, type ReactNode} from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, LinearProgress, Stack, Typography,
} from '@mui/material';
import {Box as Cube, Check, Download, HardDriveDownload, LoaderCircle, TriangleAlert} from 'lucide-react';
import {deviceProducts} from '../devices/device-products';
import {useServices} from '../ui/Application';
import {useSnapshot} from '../ui/useService';
import {bytes, DownloadService, formatSize, type Asset, type DownloadSnapshot} from './library';
import {TransferRoute} from './PeerTransfer';

export function useDownloads() {
  const app = useServices();
  const library = app.read(DownloadService);
  useSnapshot(app, library.changes, library.snapshot());
  return library;
}

export function fileTitle(file: Asset, library: DownloadSnapshot) {
  const product = deviceProducts.find(d => d.model.split('?')[0] === file.url);
  if (product) return product.name;
  const pack = library.packs.find(p => p.files.includes(file));
  const label = pack ? pack.name + ' ' + pack.version : '三维资源';
  if (file.url.endsWith('.stl')) return label + ' · 场地外观';
  if (file.url.endsWith('/cloud.bin')) return '避障实验 · 点云';
  if (file.url.endsWith('/patches.bin')) return '避障实验 · 地形分块';
  if (file.url.includes('-teaching')) return label +
    (file.url.endsWith('-teaching.glb') ? ' · 示教兼容模型' : ' · 机械臂模型');
  const suffix = file.url.endsWith('.bin') ? '边线' : '模型';
  if (pack && /(?:variant-|webots-)[a-f0-9]+/.test(file.url)) {
    const models = pack.files.filter(row=>row.url.endsWith('.glb'));
    const order = models.findIndex(row=>row.url===file.url.replace(/-edges\.bin$/, '.glb'))+1;
    const title = pack.id==='variants' ? '装配方案' : pack.name + ' 方案';
    return title + ' ' + String(order).padStart(2,'0') + ' · ' + suffix;
  }
  return label + ' · ' + suffix;
}

export function itemStatus(file: Asset, library: DownloadSnapshot) {
  const job = library.jobs.get(file.sha256);
  const installed = library.installed.has(file.sha256);
  const running = !!job && job.state !== 'failed';
  const state = installed ? '已下载' : !job ? '未下载' :
    job.state === 'failed' ? '下载失败' : job.state === 'queued' ? '等待下载' :
      job.state === 'verifying' ? '正在校验' : '正在下载';
  return {installed, running, job, state};
}

export function FileRow({file, action}: {file: Asset; action?: ReactNode}) {
  const library = useServices().read(DownloadService);
  const {installed, job, state, running} = itemStatus(file, library);
  const Icon = installed ? Check : job?.error ? TriangleAlert : running ? LoaderCircle : Cube;
  return <Stack direction="row" spacing={1.5} sx={{alignItems:'center', py:1.25, overflowWrap:'anywhere'}}>
    <Box sx={{display:'grid', color:installed?'success.main':job?.error?'error.main':'text.secondary'}}>
      <Icon size={19}/>
    </Box>
    <Box sx={{flex:1, minWidth:0}}>
      <Typography variant="body2" sx={{fontWeight:500,overflowWrap:'anywhere'}}>{fileTitle(file, library)}</Typography>
      <Typography variant="body2" color={job?.error?'error':'text.secondary'}>
        {state} · {running && job ? formatSize(job.done) + ' / ' : ''}{formatSize(file.size)}
        {job?.state==='downloading' && ' · '+Math.floor(100*job.done/Math.max(file.size,1))+'%'}
        {!!job?.speed&&' · '+formatSize(job.speed)+'/s'}
        {job?.error && ' · ' + job.error}
      </Typography>
      {running && job && <LinearProgress sx={{mt:0.75,borderRadius:'4px'}}
        variant={job.state==='downloading'?'determinate':'indeterminate'}
        value={100*job.done/Math.max(file.size,1)}/>}
    </Box>
    {action}
  </Stack>;
}

type GateProps = {
  urls: (string | null | undefined)[];
  subject: string;
  onDefer?: () => void;
  children: ReactNode;
};

// Mounted by the view that needs the files. The parent editor and its draft stay mounted.
export function DownloadGate({urls, subject, onDefer, children}: GateProps) {
  const library = useDownloads();
  const items = library.resolve(urls);
  if (!items.length) return <>{children}</>;
  if (library.checking) return <LinearProgress aria-label="检查本机资源"/>;
  const missing = library.missing(items);
  if (!missing.length) return <>{children}</>;
  return <RequiredFiles key={items.map(i=>i.sha256).join()} subject={subject}
    onDefer={onDefer} items={items} missing={missing}/>;
}

function RequiredFiles({subject, onDefer, items, missing}: {
  subject: string; onDefer?: () => void; items: Asset[]; missing: Asset[];
}) {
  const app = useServices();
  const library = app.read(DownloadService);
  const [expanded, setExpanded] = useState(false);
  const busy = missing.some(file => itemStatus(file, library).running);
  const failed = missing.some(file => itemStatus(file, library).job?.error);
  const remaining = formatSize(bytes(missing));
  // Directory cards prepare an invisible viewport before navigating. Use a portal
  // for that explicit open action and let cancel restore the card immediately.
  const close = () => { setExpanded(false); onDefer?.(); };
  return <>
    <Stack sx={{height:'100%', minHeight:132, p:2, gap:1.5, alignItems:'center', justifyContent:'center'}}>
      <HardDriveDownload size={28}/>
      <Typography variant="body2">{subject}需要 {missing.length} 项本机资源</Typography>
      <Button variant="outlined" size="small" sx={{borderRadius:'8px'}}
        onClick={()=>setExpanded(true)}>{busy?'查看下载进度':'打开资源中心'}</Button>
    </Stack>
    <Dialog open={!!onDefer||expanded} onClose={close} maxWidth="xs" fullWidth
      aria-labelledby="required-download-title" slotProps={{paper:{sx:{borderRadius:'12px', bgcolor:'#fff', overflowWrap:'anywhere'}}}}>
      <DialogTitle id="required-download-title" sx={{display:'flex',alignItems:'center',gap:1.25}}>
        <HardDriveDownload size={22}/>资源中心
      </DialogTitle>
      <DialogContent dividers sx={{py:2}}>
        <Stack direction="row" sx={{alignItems:'baseline', justifyContent:'space-between', flexWrap:'wrap', columnGap:1}}>
          <Typography sx={{fontWeight:500}}>{subject}需要的资源</Typography>
          {missing.some(file => library.jobs.get(file.sha256)?.state === 'downloading') && <TransferRoute/>}
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{mt:0.5,mb:1.5}}>
          {busy?'下载完成后自动继续':'本机还缺 '+missing.length+' 项，共 '+remaining}。下载后可跨项目复用。
        </Typography>
        {library.error && <Alert severity="error">{library.error}</Alert>}
        {items.map(item=><FileRow key={item.sha256} file={item}/>)}
      </DialogContent>
      <DialogActions disableSpacing sx={{px:{xs:1.5, sm:3}, py:2, flexWrap:'wrap', gap:1, '& button':{borderRadius:'8px'}}}>
        <Button onClick={close}>{busy?'转入后台':'暂不下载'}</Button>
        {busy ? <Button onClick={()=>library.cancel(missing)} color="error"
          startIcon={<CircularProgress color="inherit" size={15}/>}>取消下载</Button> :
          library.error ? <Button onClick={()=>app.dispatch(library.scan)}>重试</Button> :
          <Button variant="contained" disableElevation startIcon={<Download size={17}/>}
            onClick={()=>library.enqueue(missing)}>{failed?'重试':'下载'} {remaining}</Button>}
      </DialogActions>
    </Dialog>
  </>;
}

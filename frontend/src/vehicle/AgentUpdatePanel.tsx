import {useEffect,useRef,useState} from 'react';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,Stack,Tooltip,Typography} from '@mui/material';
import {Check,Copy,Download,RefreshCw} from 'lucide-react';
import {hosted} from '../downloads/peer';
import PropertySection from '../ui/PropertySection';
import {PropertyRow,PropertyRows} from '../ui/PropertyRows';
import {AgentLink} from './agent';
import type {Nuc} from './registry';
import {agentFile,archName,checkAgent,installAgent,installers,type Arch,type Offer,type UpdateStatus} from './agentUpdate';

const steps={check:'读取设备版本',download:'获取更新程序',login:'核对设备信息',upload:'传至 NUC',commit:'校验并重启',verify:'重连并确认版本'};
type Progress=UpdateStatus|{step:'check';fraction?:undefined};
const mib=(bytes:number)=>(bytes/1048576).toFixed(2)+' MiB';
function useTransfer(){
  const active=useRef<AbortController|undefined>(undefined);
  const [error,setError]=useState('');
  useEffect(()=>{
    const stop=()=>active.current?.abort();
    window.addEventListener('pagehide',stop);
    return ()=>{window.removeEventListener('pagehide',stop);stop();};
  },[]);
  async function run(action:(signal:AbortSignal)=>Promise<void>,finish:()=>void){
    if(active.current)return;
    setError('');
    const job=new AbortController();
    active.current=job;
    try{await action(job.signal);}
    catch(error){if(!job.signal.aborted)setError(error instanceof Error?error.message:'操作失败，请稍后再试。');}
    finally{active.current=undefined;finish();}
  }
  return {run,stop:()=>active.current?.abort(),error,clear:()=>setError('')};
}

export function AgentUpdate({scope,device}:{scope:string;device:Nuc}){
  const [offer,setOffer]=useState<Offer>();
  const [progress,setProgress]=useState<Progress>();
  const [file,setFile]=useState<File>();
  const transfer=useTransfer();
  const open=()=>new AgentLink(scope,device);
  const check=()=>transfer.run(async signal=>{
    setProgress({step:'check'});setOffer(undefined);setFile(undefined);
    const result=await checkAgent(open,signal);
    if(!signal.aborted)setOffer(result);
  },()=>setProgress(undefined));
  const install=()=>transfer.run(async signal=>{
    if(!offer?.available||!offer.info)return;
    const previous=offer.info;
    setOffer({...offer,available:false,notice:''});
    const result=await installAgent(open,previous,signal,setProgress,file);
    if(!signal.aborted)setOffer(result);
  },()=>{setProgress(undefined);setFile(undefined);});
  const info=offer?.info,release=offer?.release;
  const arch=info&&Object.hasOwn(archName,info.arch)?archName[info.arch as Arch]:info?.arch;
  const fraction=progress?.fraction;
  return <PropertySection title="Arena Agent">
    {info&&<PropertyRows>
      <PropertyRow label="运行版本"><Typography variant="body2" sx={{py:.5,overflowWrap:'anywhere'}}>{info.version} · {arch}</Typography></PropertyRow>
      {release&&release.version!==info.version&&<PropertyRow label="发行版本">
        <Typography variant="body2" sx={{py:.5,fontWeight:600}}>{release.version} · {mib(release.size)}</Typography>
      </PropertyRow>}
    </PropertyRows>}
    {progress?<Stack spacing={1} role="status">
      <Typography variant="body2">{steps[progress.step]}{fraction!==undefined?' · '+Math.round(fraction*100)+'%':'…'}</Typography>
      <LinearProgress aria-label={steps[progress.step]} variant={fraction===undefined?'indeterminate':'determinate'} value={(fraction??0)*100}/>
      {progress.step==='check'||progress.step==='download'||progress.step==='upload'?
        <Button size="small" sx={{alignSelf:'end'}} onClick={transfer.stop}>取消</Button>:
        <Typography color="text.secondary" variant="caption">请保持此页面打开。</Typography>}
    </Stack>:<>
      {transfer.error?<Alert severity="error" sx={{overflowWrap:'anywhere'}}>{transfer.error}</Alert>:
        offer?.notice&&<Typography role="status" variant="body2" color="text.secondary" sx={{lineHeight:1.65,overflowWrap:'anywhere'}}>
          {offer.notice}
        </Typography>}
      {!hosted&&offer?.available&&<Button component="label" variant="outlined" size="small" sx={{overflowWrap:'anywhere'}}>
        {file?.name||'选择签名程序 .bin'}<input hidden type="file" accept=".bin" onChange={e=>setFile(e.target.files?.[0])}/>
      </Button>}
      <Stack direction="row" sx={{gap:1,flexWrap:'wrap'}}>
        {offer?.available&&<Button variant="contained" size="small" onClick={install} disabled={!hosted&&!file}>安装并重启</Button>}
        <Button startIcon={<RefreshCw size={15}/>} variant={offer?.available?'text':'outlined'} size="small" onClick={check}>检查更新</Button>
        {hosted&&offer?.manual&&<AgentInstaller/>}
      </Stack>
    </>}
  </PropertySection>;
}

export function AgentInstaller(){
  const [open,show]=useState(false);
  const [progress,report]=useState<{arch:Arch;value:number}>();
  const [copied,setCopied]=useState<Arch>();
  const [saved,setSaved]=useState('');
  const transfer=useTransfer();
  const close=()=>{transfer.stop();show(false);};
  const download=(arch:Arch)=>transfer.run(async signal=>{
    report({arch,value:0});setSaved('');
    const {installer}=installers[arch];
    const bytes=await agentFile(arch,'installer',signal,n=>report({arch,value:100*n/installer.size}));
    signal.throwIfAborted();
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([bytes],{type:'application/gzip'}));
    link.download='arena-agent-linux-'+arch+'.tar.gz';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    setSaved(link.download+' 已通过校验，已交给浏览器下载。');
  },()=>report(undefined));
  if(!hosted)return null;
  return <>
    <Button size="small" variant="outlined" startIcon={<Download size={16}/>} onClick={()=>{transfer.clear();setSaved('');setCopied(undefined);show(true);}}>Agent 安装包</Button>
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm" slotProps={{paper:{sx:{borderRadius:'12px'}}}}>
      <DialogTitle>Arena Agent {installers.amd64.release.version}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">用于车载 Linux 设备。可在 NUC 上运行 <code>uname -m</code> 查看系统架构。</Typography>
          {(['amd64','arm64'] as const).map(arch=>{
            const {installer}=installers[arch];
            const label=arch==='amd64'?'x86_64 · amd64':'aarch64 · arm64';
            return <Box key={arch} sx={{border:1,borderColor:'divider',borderRadius:'10px',p:1.75}}>
              <Stack direction="row" sx={{alignItems:'center',flexWrap:'wrap',gap:1,mb:1}}>
                <Typography variant="subtitle2">{label}</Typography>
                <Typography variant="caption" color="text.secondary" sx={{mr:'auto'}}>{mib(installer.size)}</Typography>
                <Button size="small" aria-label={'下载 '+arch} disabled={!!progress} startIcon={<Download size={15}/>}
                  onClick={()=>download(arch)}>下载</Button>
              </Stack>
              <Stack direction="row" sx={{alignItems:'center',gap:1}}>
                <Typography variant="caption" sx={{fontFamily:'monospace',overflowWrap:'anywhere',userSelect:'all',flex:1,color:'text.secondary'}}>
                  SHA-256 {installer.sha256}
                </Typography>
                {navigator.clipboard&&<Tooltip title={copied===arch?'已复制':'复制摘要'}>
                  <IconButton aria-label={'复制 '+arch+' 摘要'} size="small" onClick={()=>void navigator.clipboard.writeText(installer.sha256)
                    .then(()=>setCopied(arch)).catch(()=>setSaved('请手动复制 SHA-256 摘要。'))}>
                    {copied===arch?<Check size={15}/>:<Copy size={15}/>}
                  </IconButton>
                </Tooltip>}
              </Stack>
              {progress?.arch===arch&&<LinearProgress variant="determinate" sx={{mt:1.5}} value={progress.value} aria-label={'下载 '+arch}/>}
            </Box>;
          })}
          <Typography variant="body2">将安装包复制到 NUC 并解压。首次安装请按包内 README.md 配置，已有旧版请进入解压目录执行 <code>sudo ./install.sh --upgrade</code>。</Typography>
          {transfer.error?<Alert severity="error">{transfer.error}</Alert>:saved&&<Typography variant="body2" role="status">{saved}</Typography>}
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={close}>{progress?'取消下载':'关闭'}</Button></DialogActions>
    </Dialog>
  </>;
}

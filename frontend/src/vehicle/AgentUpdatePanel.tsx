import {useState} from 'react';
import {inset,WindowFooter,WindowHeading,windowPaper} from './enrollment/Window';
import MaintenanceProgress from './MaintenanceProgress';
import {useAgentUpdates} from './useAgentUpdates';
import {Alert,Box,Button,Dialog,DialogContent,Divider,IconButton,LinearProgress,Stack,Tooltip,Typography} from '@mui/material';
import {Check,Copy,Download,PackageOpen,Server} from 'lucide-react';
import {hosted} from '../downloads/peer';
import PropertySection from '../ui/PropertySection';
import {PropertyRow,PropertyRows} from '../ui/PropertyRows';
import type {Nuc} from './registry';
import {archName,installers,type Arch} from './agentUpdate';

const steps={check:'读取设备版本',download:'获取更新程序',login:'核对设备信息',upload:'传至 NUC',commit:'校验并重启',verify:'重连并确认版本'};
const mib=(bytes:number)=>(bytes/1048576).toFixed(2)+' MiB';

export function AgentUpdate({scope,device}:{scope:string;device:Nuc}){
  const transfer = useAgentUpdates(scope, device);
  const {offer, check, install, choose, fileName} = transfer;
  const progress = transfer.progress?.step === 'installer' ? undefined : transfer.progress;
  const info=offer?.info,release=offer?.release;
  const arch=info&&Object.hasOwn(archName,info.arch)?archName[info.arch as Arch]:info?.arch;
  const fraction=progress?.fraction;
  return <PropertySection title="Arena Agent" icon={<Server size={16}/>} action={
    !progress&&<Button size="small" onClick={check}>检查更新</Button>}>
    {info&&<PropertyRows>
      <PropertyRow label="运行版本"><Typography variant="body2" sx={{py:.5,overflowWrap:'anywhere'}}>{info.version} · {arch}</Typography></PropertyRow>
      {release&&release.version!==info.version&&<PropertyRow label="发行版本">
        <Typography variant="body2" sx={{py:.5,fontWeight:600}}>{release.version} · {mib(release.size)}</Typography>
      </PropertyRow>}
    </PropertyRows>}
    {progress?<MaintenanceProgress title={steps[progress.step]} fraction={fraction}
      cancel={progress.step==='check'||progress.step==='download'||progress.step==='upload'?transfer.cancel:undefined}/>:<>
      {transfer.error?<Alert severity="error" sx={{overflowWrap:'anywhere'}}>{transfer.error.message}</Alert>:
        offer?.notice&&<Typography role="status" variant="body2" sx={{lineHeight:1.65,color:'text.secondary',overflowWrap:'anywhere'}}>
          {offer.notice}
        </Typography>}
      {!hosted&&offer?.available&&<Button component="label" variant="outlined" size="small" sx={{overflowWrap:'anywhere'}}>
        {fileName||'选择签名程序 .bin'}<input hidden type="file" accept=".bin" onChange={e=>choose(e.target.files?.[0])}/>
      </Button>}
      {offer?.available&&<Button variant="contained" sx={{alignSelf:'start'}} size="small" onClick={install}
        disabled={!hosted&&!fileName}>安装并重启</Button>}
      {hosted&&offer?.manual&&<AgentInstaller/>}
    </>}
  </PropertySection>;
}

export function AgentInstaller(){
  const [open,show]=useState(false);
  const transfer = useAgentUpdates();
  const {download} = transfer;
  const progress = transfer.progress?.step === 'installer' ? transfer.progress : undefined;
  const [copied,setCopied]=useState<Arch>();
  const [copyHint,setCopyHint]=useState('');
  const close=()=>{transfer.cancel();show(false);};
  if(!hosted)return null;
  return <>
    <Button size="small" variant="outlined" startIcon={<Download size={16}/>} onClick={()=>{transfer.clear();setCopyHint('');setCopied(undefined);show(true);}}>Agent 安装包</Button>
    <Dialog open={open} onClose={close} maxWidth={false} slotProps={{paper:{sx:{...windowPaper,width:575}}}}>
      <WindowHeading icon={PackageOpen} onClose={close}>Arena Agent {installers.amd64.release.version}</WindowHeading>
      <DialogContent dividers sx={{px:inset,py:2.5}}>
        <Stack spacing={2}>
          <Typography variant="body2" sx={{color:'text.secondary'}}>请按车载 Linux 的架构选择安装包。可在 NUC 上运行 <code>uname -m</code> 查看。</Typography>
          {(['amd64','arm64'] as const).map(arch=>{
            const {installer}=installers[arch];
            const label=arch==='amd64'?'x86_64 · amd64':'aarch64 · arm64';
            return <Box key={arch} sx={{pt:1,borderTop:1,borderColor:'divider'}}>
              <Stack direction="row" sx={{alignItems:'center',flexWrap:'wrap',gap:1,mb:1}}>
                <Typography variant="subtitle2">{label}</Typography>
                <Typography variant="caption" sx={{mr:'auto',color:'text.secondary'}}>{mib(installer.size)}</Typography>
                <Button size="small" aria-label={'下载 '+arch} disabled={!!progress} startIcon={<Download size={15}/>}
                  onClick={()=>{setCopyHint('');download(arch);}}>下载</Button>
              </Stack>
              <Stack direction="row" sx={{alignItems:'center',gap:1}}>
                <Typography component="code" variant="caption" sx={{fontSize:12,overflowWrap:'anywhere',userSelect:'all',flex:1,color:'text.secondary'}}>
                  SHA-256 {installer.sha256}
                </Typography>
                {navigator.clipboard&&<Tooltip title={copied===arch?'已复制':'复制摘要'}>
                  <IconButton aria-label={'复制 '+arch+' 摘要'} size="small" onClick={()=>void navigator.clipboard.writeText(installer.sha256)
                    .then(()=>{setCopied(arch);setCopyHint('');}).catch(()=>setCopyHint('请手动复制 SHA-256 摘要。'))}>
                    {copied===arch?<Check size={15}/>:<Copy size={15}/>}
                  </IconButton>
                </Tooltip>}
              </Stack>
              {progress?.arch===arch&&<LinearProgress variant="determinate" sx={{mt:1.5}} value={progress.fraction*100} aria-label={'下载 '+arch}/>}
            </Box>;
          })}
          <Divider/>
          <Typography variant="body2" sx={{fontSize:13,lineHeight:1.7}}>在 NUC 解压后，首次安装请按包内 README.md 配置。升级旧版请在解压目录执行 <code>sudo ./install.sh --upgrade</code>。</Typography>
          {copyHint&&<Typography variant="body2" role="status">{copyHint}</Typography>}
          {transfer.error?<Alert severity="error">{transfer.error.message}</Alert>:transfer.saved&&<Typography variant="body2" role="status">{transfer.saved} 已通过校验，已交给浏览器下载。</Typography>}
        </Stack>
      </DialogContent>
      {progress&&<WindowFooter><Button onClick={close}>取消下载</Button></WindowFooter>}
    </Dialog>
  </>;
}

import {useEffect,useState} from 'react';
import {useLocation,useNavigate} from 'react-router-dom';
import {Alert,AppBar,Box,Button,Card,CardActionArea,CardContent,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,Stack,TextField,Toolbar,Tooltip,Typography} from '@mui/material';
import {Cpu,Layers,Plus,Search,Trash2,Unplug,Link2} from 'lucide-react';
import {useServices} from '../ui/Application';
import {useCommand} from '../ui/useCommand';
import WorkspaceModes from './WorkspaceModes';
import {agentEndpoint,type Nuc} from './registry';
import {useDevices} from './useDevices';
import NucDialog from './NucDialog';
import AccessDialog from './enrollment/AccessDialog';
import QuickConnect,{type Prefill} from './enrollment/QuickConnect';
import SetupPane from './enrollment/SetupPane';
import {joinPrefix,linkLimit} from './enrollment/invitation';
import {shareProfile} from './enrollment/share';

export default function NucDevices(){
  const app=useServices();
  const location=useLocation();
  const navigate=useNavigate();
  const share=useCommand();
  const registry=useDevices();
  const {devices,scope,error,loading}=registry;
  const [edit,setEdit]=useState<Nuc|null>();
  const [remove,setRemove]=useState<Nuc>();
  const [query,search]=useState('');
  const [problem,setProblem]=useState('');
  const [quick,setQuick]=useState<{initial:'connect'|'setup';invitation?:string;key:number}>();
  const [prefill,setPrefill]=useState<Prefill>();
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    const hash=location.hash;
    if(!hash.startsWith(joinPrefix)&&hash!=='#connect'&&hash!=='#setup')return;
    navigate({pathname:location.pathname,search:location.search,hash:''},{replace:true});
    if(hash.length>linkLimit){setProblem('接入链接过长，请重新复制。');return;}
    if(edit!==undefined||remove)return;
    setProblem('');
    setNotice('');
    // Native hash changes can reuse the same history key, even for different
    // invitations. Drop the old dialog, including pending checks and consent.
    setQuick(previous=>({initial:hash==='#setup'?'setup':'connect',
      invitation:hash.startsWith(joinPrefix)?hash:undefined,key:(previous?.key??0)+1}));
  },[location.hash,location.key]);
  function apply(target:Prefill){
    const matches=devices.filter(d=>agentEndpoint(d)===agentEndpoint(target));
    setQuick(undefined);
    if(matches.length>1){
      search(target.host);
      setProblem('这个地址已登记多个账号，请打开对应的设备卡片。');
      return;
    }
    setPrefill(target);
    setEdit(matches[0]??null);
  }
  function copy(d:Nuc){
    if(!d.access)return;
    setNotice('');
    setProblem('');
    void share.submit(shareProfile(d.access.profile,window.location.origin),{
      success:()=>setNotice('已复制「'+d.name+'」的接入链接，仅含地址和公开证书。'),
      failure:e=>setProblem(e.message),
    });
  }
  function closeEditor(){setEdit(undefined);setPrefill(undefined);}
  const removing=registry.writing==='remove';
  const confirmRemove = async () => {
    if (!remove) return;
    const result=await registry.remove(remove);
    if (!result) return;
    setProblem(result._tag==='Failure' ? result.failure.message : '');
    setRemove(undefined);
  };
  const visible=devices.filter(d=>[d.name,d.user,d.host].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
  const add=<Stack direction="row" sx={{gap:1,alignItems:'center',justifyContent:'center',flexWrap:'wrap','& .MuiButton-root':{borderRadius:'8px',px:1.8}}}>
    <Button variant="contained" disabled={loading||!!error} startIcon={<Unplug size={17}/>}
      onClick={()=>{setNotice('');setProblem('');setQuick({initial:'connect',key:0});}}>快速接入</Button>
    <Button variant="outlined" disabled={loading||!!error} startIcon={<Plus size={17}/>} onClick={()=>setEdit(null)}>添加 NUC</Button>
  </Stack>;
  return <Box className="app-shell">
    <AppBar position="fixed" elevation={0} className="app-bar">
      <Toolbar><Layers size={24}/><Typography variant="h6" sx={{ml:1.5,flexGrow:1}}>GKD Arena</Typography></Toolbar>
    </AppBar>
    <Box component="main" className="main-content">
      <Toolbar/>
      <Box className="page-content">
        <Stack direction="row" sx={{mb:2,gap:1.5,alignItems:'center',flexWrap:'wrap'}}>
          <WorkspaceModes view="nuc"/>
          <TextField size="small" placeholder="搜索 NUC" value={query} onChange={e=>search(e.target.value)} sx={{mr:'auto'}}
            slotProps={{htmlInput:{'aria-label':'搜索 NUC'},input:{startAdornment:<Search size={18} style={{marginRight:8}}/>}}}/>
          {!!devices.length&&add}
        </Stack>
        {(error||problem)&&<Alert severity="error">{error||problem}</Alert>}
        {notice&&<Alert severity="success" onClose={()=>setNotice('')}>{notice}</Alert>}
        {loading?<LinearProgress/>:!devices.length?<Stack spacing={2} sx={{alignItems:'center',py:9}}>
          <Cpu size={40} color="#6750a4"/><Typography variant="h6">车载计算设备</Typography>
          <Typography color="text.secondary" sx={{textAlign:'center'}}>用 IP 或接入链接添加设备。新机器可在「快速接入」中自动安装 Agent。</Typography>{add}
        </Stack>:!visible.length?<Typography color="text.secondary" sx={{p:4,textAlign:'center'}}>没有匹配的设备</Typography>:
          <Box className="card-grid" sx={{gridTemplateColumns:'repeat(auto-fill,minmax(min(100%,300px),1fr))'}}>
            {visible.map(d=><Card variant="outlined" key={d.id} sx={{position:'relative'}}>
              <CardActionArea onClick={()=>setEdit(d)} aria-label={'编辑 '+d.name}>
                <CardContent sx={{overflowWrap:'anywhere'}}>
                  <Cpu size={28} color="#6750a4"/>
                  <Typography variant="h6" sx={{mt:2}}>{d.name}</Typography>
                  <Typography variant="body2" color="text.secondary">{agentEndpoint(d)}</Typography>
                  <Typography variant="caption" color="text.secondary">SSH · {d.user}</Typography>
                  {d.access&&d.access.expires-Date.now()<30*86400000&&<Typography variant="body2" color="warning.main">
                    {d.access.expires<=Date.now()?'证书已过期':'证书将于 '+new Date(d.access.expires).toLocaleDateString('zh-CN')+' 到期'}
                  </Typography>}
                </CardContent>
              </CardActionArea>
              {d.access&&<Tooltip title="复制接入链接"><span style={{position:'absolute',top:8,right:50}}>
                <IconButton aria-label={'复制接入链接 '+d.name} onClick={()=>copy(d)} disabled={share.busy}><Link2 size={18}/></IconButton>
              </span></Tooltip>}
              <Tooltip title="移除设备"><IconButton aria-label={'移除 '+d.name} onClick={()=>setRemove(d)} sx={{position:'absolute',top:8,right:8}}><Trash2 size={18}/></IconButton></Tooltip>
            </Card>)}
          </Box>}
      </Box>
    </Box>
    {quick&&!loading&&!error&&<AccessDialog key={scope+'-'+quick.key}
      app={app} onClose={()=>setQuick(undefined)} quick={{...quick,
        connect:flow=><QuickConnect flow={flow} apply={apply}/>,
        setup:flow=><SetupPane flow={flow}/>,
      }}/>}
    {edit!==undefined&&<NucDialog key={scope} registry={registry} device={edit??undefined} prefill={prefill} onClose={closeEditor}
      onSaved={()=>{closeEditor();search('');}}/>}
    <Dialog open={!!remove} onClose={()=>{if (!removing) setRemove(undefined);}}>
      <DialogTitle>移除 {remove?.name}？</DialogTitle>
      <DialogContent>此浏览器上保存的设备和密码会一并移除。关联的机器人需要重新选择 NUC。</DialogContent>
      <DialogActions><Button disabled={removing} onClick={()=>setRemove(undefined)}>取消</Button>
        <Button color="error" disabled={removing} onClick={confirmRemove}>移除</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}

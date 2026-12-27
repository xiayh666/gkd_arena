import {useEffect,useState} from 'react';
import {useLocation,useNavigate} from 'react-router-dom';
import {Alert,AppBar,Box,Button,ButtonBase,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,Stack,TextField,Toolbar,Tooltip,Typography} from '@mui/material';
import {Cable,Layers,PackagePlus,Search,Trash2,ShieldCheck,ShieldAlert,Link2,X} from 'lucide-react';
import {useServices} from '../ui/Application';
import {useCommand} from '../ui/useCommand';
import NucIllustration from './NucIllustration';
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
      setProblem('这个地址已登记多个账号，请打开对应的设备。');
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
  const empty=!devices.length;
  function open(initial:'connect'|'setup'){
    setNotice('');
    setProblem('');
    setQuick({initial,key:0});
  }
  const add=<Stack direction="row" sx={{gap:1,alignItems:'center',justifyContent:'center',flexWrap:'wrap',
    '& .MuiButton-root':{borderRadius:'8px',boxShadow:'none',px:{xs:1,sm:empty?2:1.5},fontSize:{xs:13,sm:14},minHeight:empty?40:36},
    '& .MuiButton-text':{fontSize:13}}}>
    <Button variant="contained" startIcon={<Cable size={17}/>} onClick={()=>open('connect')}>快速接入</Button>
    <Button variant="outlined" startIcon={<PackagePlus size={17}/>} onClick={()=>open('setup')}>安装 Agent</Button>
    <Button size="small" onClick={()=>setEdit(null)} sx={empty?{flexBasis:'100%',flexGrow:0,maxWidth:'fit-content'}:{}}>手动添加 NUC</Button>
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
          {!empty&&<>
            <TextField size="small" placeholder="搜索名称、地址或账号" value={query} onChange={e=>search(e.target.value)}
              sx={{mr:'auto',flex:'1 1 215px',maxWidth:320,'& .MuiInputBase-root':{fontSize:14,height:38,borderRadius:'8px'}}}
              slotProps={{htmlInput:{'aria-label':'搜索 NUC'},input:{startAdornment:<Search size={18} style={{marginRight:8}}/>,
                endAdornment:query&&<IconButton size="small" aria-label="清空搜索" edge="end" onClick={()=>search('')}><X size={16}/></IconButton>}}}/>
            {!loading&&!error&&add}
          </>}
        </Stack>
        {(error||problem)&&<Alert severity="error">{error||problem}</Alert>}
        {notice&&<Alert severity="success" onClose={()=>setNotice('')}>{notice}</Alert>}
        {loading?<LinearProgress/>:error?null:empty?
          <Stack sx={{alignItems:'center',justifyContent:'center',minHeight:'calc(100dvh - 176px)',pb:'8vh',textAlign:'center'}}>
            <NucIllustration/>
            <Typography component="h1" sx={{fontSize:24,fontWeight:600,mt:2.5}}>添加车载 NUC</Typography>
            <Typography variant="body2" sx={{mt:1,mb:3,lineHeight:1.7,textWrap:'balance',color:'text.secondary'}}>
              输入局域网 IP 或粘贴接入链接。新设备请先安装 Agent。
            </Typography>
            <Box sx={{maxWidth:325}}>{add}</Box>
          </Stack>:!visible.length?
          <Stack spacing={1.5} sx={{alignItems:'center',mt:10,color:'text.secondary'}}>
            <Search size={28}/><Typography variant="body2">没有匹配的设备</Typography>
            <Button size="small" onClick={()=>search('')}>显示全部设备</Button>
          </Stack>:
          <Box component="ul" aria-label="车载 NUC" sx={{m:0,mt:2.5,p:0,border:1,borderColor:'divider',borderRadius:'12px',
            listStyle:'none',overflow:'hidden',containerType:'inline-size'}}>
            {visible.map(d=><DeviceRow key={d.id} device={d} edit={()=>setEdit(d)} remove={()=>setRemove(d)}
              copy={()=>copy(d)} sharing={share.busy}/>)}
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
    <Dialog slotProps={{paper:{sx:{borderRadius:'12px',maxWidth:440,overflowWrap:'anywhere',
      '& .MuiButton-root':{borderRadius:'8px'},'& .MuiDialogActions-root':{p:2}}}}} open={!!remove} onClose={()=>{if (!removing) setRemove(undefined);}}>
      <DialogTitle>移除 {remove?.name}？</DialogTitle>
      <DialogContent sx={{fontSize:14,color:'text.secondary',lineHeight:1.7}}>此浏览器上保存的设备和密码会一并移除。关联的机器人需要重新选择 NUC。</DialogContent>
      <DialogActions><Button disabled={removing} onClick={()=>setRemove(undefined)}>取消</Button>
        <Button color="error" variant="contained" disableElevation disabled={removing} onClick={confirmRemove}>移除</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}

function DeviceRow({device,edit,remove,copy,sharing}:{
  device:Nuc;edit:()=>void;remove:()=>void;copy:()=>void;sharing:boolean;
}){
  const {name,host,port,user,access}=device;
  const remaining=access?access.expires-Date.now():Infinity;
  const expires=remaining<30*86400000;
  const Shield=expires?ShieldAlert:ShieldCheck;
  return <Box component="li" sx={{display:'flex',alignItems:'center',pr:1.5,gap:.5,
    '&+&':{borderTop:1,borderColor:'divider'},'&:hover,&:focus-within':{bgcolor:'action.hover'},
    '@container (max-width: 520px)':{pr:.5,gap:0}}}>
    <ButtonBase aria-label={'编辑 '+name} onClick={edit} sx={{flex:1,minWidth:0,textAlign:'left',py:2,px:2.5,
      display:'grid',gridTemplateColumns:'auto minmax(134px,1fr) minmax(160px,1fr) minmax(145px,1fr)',columnGap:2,rowGap:.5,
      '&.Mui-focusVisible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:-3},
      '@container (max-width: 745px)':{gridTemplateColumns:'auto minmax(0,1fr)',px:1.5,columnGap:1.5,'& > svg':{gridRow:'1 / span 3'}},
      '@container (max-width: 390px)':{gridTemplateColumns:'minmax(0,1fr)','& > svg':{display:'none'}}}}>
      <NucIllustration small/>
      <Typography component="span" sx={{display:'grid',gap:.25,overflowWrap:'anywhere',fontWeight:600,fontSize:15}}>
        {name}<Typography component="span" variant="caption" sx={{color:'text.secondary'}}>SSH · {user}</Typography>
      </Typography>
      <Typography component="span" variant="body2" sx={{overflowWrap:'anywhere',fontVariantNumeric:'tabular-nums'}}>
        {host}<Box component="span" sx={{color:'text.secondary'}}>:{port}</Box>
      </Typography>
      <Typography component="span" variant="caption" sx={{color:remaining<=0?'error.main':expires?'#924800':'text.secondary',
        display:'flex',gap:.75,alignItems:'center','& svg':{flexShrink:0}}}>
        {access&&<Shield size={15}/>}
        {!access?'未保存证书':remaining<=0?'证书已过期':(expires?'即将到期 · ':'证书有效至 ')+new Date(access.expires).toLocaleDateString('zh-CN')}
      </Typography>
    </ButtonBase>
    <Stack direction="row" sx={{minWidth:76,justifyContent:'end','@container (max-width: 520px)':{minWidth:0},
      '@container (max-width: 390px)':{flexDirection:'column',gap:.5}}}>
      {access&&<Tooltip title="复制接入链接"><span><IconButton aria-label={'复制接入链接 '+name} onClick={copy} disabled={sharing}>
        <Link2 size={18}/>
      </IconButton></span></Tooltip>}
      <Tooltip title="移除设备"><IconButton aria-label={'移除 '+name} onClick={remove} sx={{'&:hover':{color:'error.main'}}}>
        <Trash2 size={17}/>
      </IconButton></Tooltip>
    </Stack>
  </Box>;
}

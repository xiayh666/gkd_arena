import {useState} from 'react';
import {Alert,AppBar,Box,Button,Card,CardActionArea,CardContent,Dialog,DialogActions,DialogContent,DialogTitle,IconButton,LinearProgress,Stack,TextField,Toolbar,Tooltip,Typography} from '@mui/material';
import {Cpu,Layers,Plus,Search,Trash2} from 'lucide-react';
import WorkspaceModes from './WorkspaceModes';
import {agentEndpoint,type Nuc} from './registry';
import {useDevices} from './useDevices';
import NucDialog from './NucDialog';
import {AgentInstaller} from './AgentUpdatePanel';

export default function NucDevices(){
  const registry=useDevices();
  const {devices,scope,error,loading}=registry;
  const [edit,setEdit]=useState<Nuc|null>();
  const [remove,setRemove]=useState<Nuc>();
  const [query,search]=useState('');
  const [problem,setProblem]=useState('');
  const removing=registry.writing==='remove';
  const confirmRemove = async () => {
    if (!remove) return;
    const result=await registry.remove(remove);
    if (!result) return;
    setProblem(result._tag==='Failure' ? result.failure.message : '');
    setRemove(undefined);
  };
  const visible=devices.filter(d=>[d.name,d.user,d.host].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
  const add=<Button variant="contained" disabled={loading||!!error} startIcon={<Plus size={17}/>} onClick={()=>setEdit(null)}>添加 NUC</Button>;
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
          <AgentInstaller/>
          {!!devices.length&&add}
        </Stack>
        {(error||problem)&&<Alert severity="error">{error||problem}</Alert>}
        {loading?<LinearProgress/>:!devices.length?<Stack spacing={2} sx={{alignItems:'center',py:9}}>
          <Cpu size={40} color="#6750a4"/><Typography variant="h6">车载计算设备</Typography>
          <Typography color="text.secondary">登记后，在「机器人」中打开目标机器人，在「组件」的模块树中选「车载 NUC」进行绑定。</Typography>{add}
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
              <Tooltip title="移除设备"><IconButton aria-label={'移除 '+d.name} onClick={()=>setRemove(d)} sx={{position:'absolute',top:8,right:8}}><Trash2 size={18}/></IconButton></Tooltip>
            </Card>)}
          </Box>}
      </Box>
    </Box>
    {edit!==undefined&&<NucDialog key={scope} registry={registry} device={edit??undefined} onClose={()=>setEdit(undefined)}
      onSaved={()=>{setEdit(undefined);search('');}}/>}
    <Dialog open={!!remove} onClose={()=>{if (!removing) setRemove(undefined);}}>
      <DialogTitle>移除 {remove?.name}？</DialogTitle>
      <DialogContent>此浏览器上保存的设备和密码会一并移除。关联的机器人需要重新选择 NUC。</DialogContent>
      <DialogActions><Button disabled={removing} onClick={()=>setRemove(undefined)}>取消</Button>
        <Button color="error" disabled={removing} onClick={confirmRemove}>移除</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}

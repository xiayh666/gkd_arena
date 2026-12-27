import * as Layer from 'effect/Layer';
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Box,Button,CssBaseline,Stack,ThemeProvider,Typography} from '@mui/material';
import {ShieldCheck} from 'lucide-react';
import {launch,type Application} from '../src/core/application';
import {makeTheme} from '../src/theme';
import AccessDialog from '../src/vehicle/enrollment/AccessDialog';

function Offline({app}:{app:Application<never>}){
  const [open,show]=useState(true);
  return <ThemeProvider theme={makeTheme(matchMedia('(prefers-reduced-motion: reduce)').matches)}>
    <CssBaseline/>
    <Box component="main" sx={{minHeight:'100dvh',display:'grid',placeItems:'center',p:2,bgcolor:'#f2eef8'}}>
      {!open&&<Stack spacing={1.75} sx={{alignItems:'start',maxWidth:475,bgcolor:'background.paper',p:3,borderRadius:'12px'}}>
        <ShieldCheck color="#6750a4" size={28}/>
        <Typography variant="h6">NUC 局域网接入</Typography>
        <Typography variant="body2" color="text.secondary">离线签发证书、接入新电脑和生成车端命令。此页不会连接车辆或发送文件。</Typography>
        <Button variant="contained" onClick={()=>show(true)} sx={{borderRadius:'8px'}}>打开接入工具</Button>
      </Stack>}
      {open&&<AccessDialog app={app} onClose={()=>show(false)}/>}
    </Box>
  </ThemeProvider>;
}

// No credentials, workspace services, Agent connection or project inventory.
const root=createRoot(document.getElementById('root')!);
const close=launch(Layer.empty,app=>root.render(<Offline app={app}/>),()=>{
  root.render(<p>离线工具无法启动，请使用支持 Web Crypto 的新版浏览器。</p>);
});
window.addEventListener('pagehide',e=>{if(!e.persisted){root.unmount();void close();}});

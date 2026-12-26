import {useEffect,useState} from 'react';
import {Alert,Box,Button,Stack,Typography} from '@mui/material';
import {Play,Square} from 'lucide-react';
import type {DebugTools} from './useDebugTools';

export default function ShortcutPanel({v}:{v:DebugTools}){
  const [output,write]=useState('');
  const [state,set]=useState('');
  const [selected,select]=useState('');
  const running=state==='running';
  useEffect(()=>{
    const release=v.link.listen(e=>{
      if(e.type==='output')write(prev=>(prev+e.text).slice(-262144));
      if(e.type==='shortcut')set(e.state);
    });
    return ()=>{release();};
  },[v.link]);
  if(!v.status.shortcuts.length)return <Alert severity="info">这台 NUC 尚未配置快捷指令。</Alert>;
  return <Stack spacing={1.5} sx={{p:2,height:'100%',boxSizing:'border-box'}}>
    <Stack direction="row" sx={{gap:1,flexWrap:'wrap'}}>
      {v.status.shortcuts.map(c=><Button key={c.id} disabled={running} startIcon={<Play size={16}/>}
        variant={c.id===selected?'contained':'outlined'} onClick={()=>{
          if(v.link.send({type:'shortcut.run',id:c.id})){select(c.id);set('running');write('');}
        }}>{c.name}</Button>)}
      {running&&<Button color="inherit" startIcon={<Square size={15}/>} onClick={()=>v.link.send({type:'shortcut.stop'})}>停止</Button>}
    </Stack>
    {state&&<Typography variant="body2" color={state==='failed'?'error':'text.secondary'} role="status">
      {state==='running'?'执行中…':state==='finished'?'已完成':state==='stopped'?'已停止':state==='busy'?'另一条指令正在运行':'执行失败，请检查指令权限或输出长度'}
    </Typography>}
    <Box component="pre" aria-label="快捷指令输出" sx={{overflow:'auto',flex:1,m:0,minHeight:140,p:2,borderRadius:'8px',
      fontSize:14,lineHeight:1.6,whiteSpace:'pre-wrap',overflowWrap:'anywhere',bgcolor:'#191720',color:'#f1eef7'}}>
      {output}
    </Box>
  </Stack>;
}

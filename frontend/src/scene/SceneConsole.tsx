import {Box, Stack, Typography} from '@mui/material';
import {Terminal} from 'lucide-react';
import {useLayoutEffect, useRef} from 'react';
import type {ControlLog} from '../simulation/runtime';

const palette = ['#333333','#b3261e','#28733c','#885900','#345ca8','#8b4192','#006d75','#686868'];
function colored(text:string) {
  let color:string|undefined, bold = false;
  return text.split(/(\x1b\[[\d;]*m)/).map((part,index) => {
    if (!part.startsWith('\x1b[')) return <span key={index} style={{color,fontWeight:bold?700:undefined}}>{part}</span>;
    for (const value of part.slice(2,-1).split(';').map(Number)) {
      if (!value) { color = undefined; bold = false; }
      else if (value === 1 || value === 22) bold = value === 1;
      else if (value === 39) color = undefined;
      else if (value >= 30 && value <= 37) color = palette[value-30];
      else if (value >= 90 && value <= 97) color = palette[value-90];
    }
    return null;
  });
}
export default function SceneConsole({logs = [], error, issues, offline}:{
  logs?: readonly ControlLog[]; error?:string; offline:boolean;
  issues:readonly {key:string;name:string;details:string[]}[];
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = logs.at(-1)?.id;
  useLayoutEffect(() => {
    if (following.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [last,error,issues.length]);
  if (!logs.length && !error && !issues.length && !offline)
    return <Stack spacing={1} sx={{alignItems:'center',justifyContent:'center',height:'100%',color:'text.secondary'}}>
      <Terminal size={24} aria-hidden/><Typography variant="body2">空空如也~</Typography>
    </Stack>;
  return <Box ref={scroll} role="log" aria-label="运行日志" aria-live="off"
    onScroll={event=>{const el=event.currentTarget; following.current=el.scrollHeight-el.clientHeight-el.scrollTop<12;}}
    sx={{height:'100%',overflow:'auto',fontFamily:'monospace',fontSize:13,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>
    {logs.map(line=><Box key={line.id} sx={{color:line.stream==='stderr'?'error.main':line.stream==='warning'?'warning.dark':'text.primary'}}>
      <Box component="span" sx={{color:'text.secondary'}}>[{line.stream==='warning'?'Arena':line.stream} · {line.robot}] </Box>{colored(line.text)}
    </Box>)}
    {error && <Box color="error.main">[Arena] {error}</Box>}
    {offline && <Box color="warning.dark">[Arena] 连接已断开，无法获取运行故障。</Box>}
    {issues.map(issue=><Box key={issue.key} color="error.main">[Arena] {issue.name} · {issue.details.join('、')}</Box>)}
  </Box>;
}

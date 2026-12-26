import * as Effect from 'effect/Effect';
import {useMemo,useState} from 'react';
import {Box,Button,IconButton,Stack,Tooltip,Typography} from '@mui/material';
import {Eraser,SquareTerminal} from 'lucide-react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {AgentLink} from './agent';
import {useService} from '../ui/useService';
import {TerminalSession, terminalLayer, type TerminalView, type TerminalPhase} from './terminal';

function surface(root:HTMLDivElement) {
  return Effect.gen(function*() {
    const term = yield* Effect.acquireRelease(Effect.sync(() => new Terminal({
      cursorBlink:true,scrollback:3000,fontFamily:'"DejaVu Sans Mono",monospace',fontSize:14,
      lineHeight:1.18,theme:{background:'#191720',foreground:'#f1eef7',cursor:'#d0bcff'},
      linkHandler:{activate(){}},disableStdin:true,allowProposedApi:false,
    })), terminal => Effect.sync(() => terminal.dispose()));
    const fit=new FitAddon();
    term.loadAddon(fit);
    term.open(root);
    for(const code of [8,52])term.parser.registerOscHandler(code,()=>true);
    const paste=(e:ClipboardEvent)=>{
      const text=e.clipboardData?.getData('text/plain')||'';
      if(text.length>128*1024||(/[\r\n\x1b]/.test(text)&&!window.confirm('粘贴的多行文本可能立即执行命令，继续粘贴？'))){
        e.preventDefault();e.stopImmediatePropagation();
      }
    };
    return {
      fit() {
        if(root.offsetWidth<32||root.offsetHeight<32)return;
        fit.fit();
        return {cols:term.cols,rows:term.rows};
      },
      input(write,resize) {
        const observer=new ResizeObserver(resize);
        observer.observe(root);
        const encoder=new TextEncoder();
        const data=term.onData(text=>write(encoder.encode(text)));
        const binary=term.onBinary(text=>write(Uint8Array.from(text,c=>c.charCodeAt(0))));
        root.addEventListener('paste',paste,true);
        return () => {
          observer.disconnect();
          root.removeEventListener('paste',paste,true);
          binary.dispose();
          data.dispose();
        };
      },
      enable(active){term.options.disableStdin=!active;},
      write:bytes=>term.write(bytes),
      clear:()=>term.clear(),
      reset:()=>{term.reset();term.clear();},
      focus:()=>term.focus(),
    } satisfies TerminalView;
  });
}
const changes=Effect.map(TerminalSession, session=>session.changes);

export default function TerminalPanel({link}:{link:AgentLink}){
  const [root,host]=useState<HTMLDivElement|null>(null);
  const layer=useMemo(()=>root?terminalLayer(link,surface(root)):null,[link,root]);
  const {state,dispatch,ready}=useService(layer,changes,'closed' as TerminalPhase);
  const open=state==='open';
  return <Stack sx={{minHeight:210,height:'100%'}}>
    <Stack direction="row" sx={{alignItems:'center',gap:1,px:1,py:.5}}>
      <Button disabled={!ready||state==='opening'||state==='closing'} startIcon={<SquareTerminal size={17}/>} size="small"
        onClick={()=>dispatch(Effect.flatMap(TerminalSession, session=>open?session.close:session.open))}>
        {open?'结束终端':state==='opening'?'正在打开…':state==='closing'?'正在关闭…':'打开终端'}
      </Button>
      {state==='failed'&&<Typography color="error" variant="body2">无法启动 SSH 终端</Typography>}
      <Box sx={{flex:1}}/>
      <Tooltip title="清屏"><IconButton disabled={!open} aria-label="清屏" size="small" onClick={()=>dispatch(Effect.flatMap(TerminalSession, session=>session.clear))}><Eraser size={17}/></IconButton></Tooltip>
    </Stack>
    <Box ref={host} aria-label="SSH 终端输入区" onClick={()=>dispatch(Effect.flatMap(TerminalSession, session=>session.focus))} onKeyDown={e=>e.stopPropagation()}
      sx={{flex:1,minHeight:0,overflow:'hidden',bgcolor:'#191720',p:1,'& .xterm':{height:'100%'}}}/>
  </Stack>;
}

import {useEffect,useRef,useState} from 'react';
import {Box,Button,IconButton,Stack,Tooltip,Typography} from '@mui/material';
import {Eraser,SquareTerminal} from 'lucide-react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {AgentLink} from './agent';

export default function TerminalPanel({link}:{link:AgentLink}){
  const host=useRef<HTMLDivElement>(null);
  const controller=useRef<{open:()=>void;clear:()=>void;focus:()=>void}>();
  const [state,set]=useState('closed');
  useEffect(()=>{
    const root=host.current!;
    let active=false,pending=false;
    const term=new Terminal({cursorBlink:true,scrollback:3000,fontFamily:'"DejaVu Sans Mono",monospace',fontSize:14,
      lineHeight:1.18,theme:{background:'#191720',foreground:'#f1eef7',cursor:'#d0bcff'},
      linkHandler:{activate(){}},disableStdin:true,allowProposedApi:false});
    const fit=new FitAddon();
    term.loadAddon(fit);
    term.open(root);
    for(const code of [8,52])term.parser.registerOscHandler(code,()=>true);
    function resize(){
      if(root.offsetWidth<32||root.offsetHeight<32)return;
      fit.fit();
      if(active)link.send({type:'terminal.resize',cols:term.cols,rows:term.rows});
    }
    const observer=new ResizeObserver(resize);
    observer.observe(root);
    const encoder=new TextEncoder();
    term.onData(data=>{if(active)link.send(encoder.encode(data));});
    term.onBinary(data=>{if(active)link.send(Uint8Array.from(data,c=>c.charCodeAt(0)));});
    const paste=(e:ClipboardEvent)=>{
      const text=e.clipboardData?.getData('text/plain')||'';
      if(text.length>128*1024||(/[\r\n\x1b]/.test(text)&&!window.confirm('粘贴的多行文本可能立即执行命令，继续粘贴？'))){
        e.preventDefault();e.stopImmediatePropagation();
      }
    };
    root.addEventListener('paste',paste,true);
    const release=link.listen(event=>{
      if(event.type==='binary'&&active)term.write(event.data);
      if(event.type==='terminal'){
        pending=false;active=event.state==='open';term.options.disableStdin=!active;
        set(event.state);
        if(active){resize();term.focus();}
      }
    });
    controller.current={clear:()=>term.clear(),focus:()=>term.focus(),open:()=>{
      if(active||pending)return;
      term.reset();term.clear();resize();
      pending=link.send({type:'terminal.open',cols:term.cols,rows:term.rows});
      if(pending)set('opening');
    }};
    return ()=>{
      observer.disconnect();root.removeEventListener('paste',paste,true);
      release();controller.current=undefined;
      if(active||pending)link.send({type:'terminal.close'});
      term.dispose();
    };
  },[link]);
  const open=state==='open';
  return <Stack sx={{minHeight:210,height:'100%'}}>
    <Stack direction="row" sx={{alignItems:'center',gap:1,px:1,py:.5}}>
      <Button disabled={state==='opening'} startIcon={<SquareTerminal size={17}/>} size="small"
        onClick={()=>{if(open)link.send({type:'terminal.close'});else controller.current?.open();}}>
        {open?'结束终端':state==='opening'?'正在打开…':'打开终端'}
      </Button>
      {state==='failed'&&<Typography color="error" variant="body2">无法启动 SSH 终端</Typography>}
      <Box sx={{flex:1}}/>
      <Tooltip title="清屏"><IconButton disabled={!open} aria-label="清屏" size="small" onClick={()=>controller.current?.clear()}><Eraser size={17}/></IconButton></Tooltip>
    </Stack>
    <Box ref={host} aria-label="SSH 终端输入区" onClick={()=>controller.current?.focus()} onKeyDown={e=>e.stopPropagation()}
      sx={{flex:1,minHeight:0,overflow:'hidden',bgcolor:'#191720',p:1,'& .xterm':{height:'100%'}}}/>
  </Stack>;
}

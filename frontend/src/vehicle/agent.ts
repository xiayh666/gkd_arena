import * as Effect from 'effect/Effect';
import {poll} from '../core/tasks';
import {agentURL,loginPassword,type Nuc} from './registry';
import {busName,type Packet} from './can';

export type AgentInfo={version:string;arch:string;managed:boolean;signer?:string};
export type AgentRelease={version:string;arch:string;size:number;sha256:string;signer:string;signature:string};
export type Shortcut={id:string;name:string};
export type Status={
  phase:'offline'|'connecting'|'connected';error?:string;
  buses:string[];shortcuts:Shortcut[];agent?:AgentInfo;
};
type Message =
 | {type:'terminal.open'|'terminal.resize';cols:number;rows:number}
 | {type:'terminal.close'|'can.stop'|'shortcut.stop'|'ping'}
 | {type:'can.start';buses:string[]}
 | {type:'shortcut.run';id:string}
 | {type:'update.begin';release:AgentRelease}
 | {type:'update.commit'};
export type AgentEvent =
 | {type:'can'|'terminal'|'shortcut';state:string}
 | {type:'frames'}&Packet
 | {type:'binary';data:Uint8Array}
 | {type:'output';text:string}
 | {type:'update';state:string;bytes?:number}
 | {type:'offline';reason?:string};
type Listener=(e:AgentEvent)=>void;
const offline:Status={phase:'offline',buses:[],shortcuts:[]};
const offlineHint='无法连接 NUC，请检查网络、Agent 地址、证书和浏览器的本地网络权限。';

/** One connection per selected physical robot. No command retry, browser
 * proxy, project backend or remote host parameter is involved. */
export class AgentLink {
  private listeners=new Set<Listener>();
  private changes=new Set<()=>void>();
  private state=offline;
  private generation=0;
  private socket?:WebSocket;
  private stopHeartbeat?: () => void;
  private last=0;
  constructor(readonly scope:string,readonly device?:Nuc){}
  snapshot=()=>this.state;
  subscribe=(fn:()=>void)=>{this.changes.add(fn);return ()=>{this.changes.delete(fn);};};
  listen=(fn:Listener)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn);};};
  private notify(e:AgentEvent){for(const listener of this.listeners)listener(e);}
  private update(value:Status){this.state=value;for(const fn of this.changes)fn();}
  disconnect=(error?:string)=>{
    this.generation++;
    this.stopHeartbeat?.();
    this.stopHeartbeat = undefined;
    const socket=this.socket;
    this.socket=undefined;
    if(socket){
      socket.onopen=socket.onmessage=socket.onclose=socket.onerror=null;
      socket.close();
    }
    this.update({...offline,error});
    this.notify({type:'offline',reason:error});
  };
  connect=async()=>{
    const device=this.device;
    if(!device||this.socket||this.state.phase==='connecting')return;
    const generation=++this.generation;
    this.update({...offline,phase:'connecting'});
    let secret='';
    try{
      secret=await loginPassword(this.scope,device);
      if(this.generation!==generation)return;
      const ws=new WebSocket(agentURL(device));
      ws.binaryType='arraybuffer';
      this.socket=ws;
      this.last=performance.now();
      const heartbeat = Effect.sync(() => {
        if(this.socket!==ws)return;
        const online=this.state.phase==='connected';
        if(performance.now()-this.last>(online?65000:20000)){this.disconnect('NUC 未响应，连接已关闭。');return;}
        if(online)this.send({type:'ping'});
      });
      this.stopHeartbeat = Effect.runCallback(Effect.delay(poll(heartbeat, 10000), 10000));
      ws.onopen=()=>{
        if(this.socket!==ws)return;
        // Login is always the first encrypted frame. No credentials in
        // HTTP headers, the WebSocket URL, browser history or project state.
        ws.send(JSON.stringify({type:'login',user:device.user,password:secret}));
        secret='';
      };
      ws.onerror=()=>{if(this.socket===ws)this.disconnect(offlineHint);};
      ws.onclose=()=>{if(this.socket===ws)this.disconnect('NUC 连接已断开。');};
      ws.onmessage=({data})=>{
        if(this.socket!==ws)return;
        this.last=performance.now();
        try{
          if(data instanceof ArrayBuffer){
            if(data.byteLength>32768||this.state.phase!=='connected')throw Error();
            this.notify({type:'binary',data:new Uint8Array(data)});
            return;
          }
          if(typeof data!=='string'||data.length>256*1024)throw Error();
          const msg=JSON.parse(data);
          if(msg.type==='connection'){
            if(msg.state==='pong')return;
            this.disconnect(msg.state==='denied'?'SSH 登录失败，请核对用户名、密码及 NUC 主机公钥。连续失败后请稍后重试。':'Agent 拒绝了本次请求。');
            return;
          }
          if(msg.type==='ready'&&this.state.phase==='connecting'){
            if(msg.version!==1||!Array.isArray(msg.buses)||msg.buses.length>8||
              !msg.buses.every((b:unknown)=>typeof b==='string'&&busName.test(b))||
              !Array.isArray(msg.shortcuts)||msg.shortcuts.length>32||
              !msg.shortcuts.every((s:Shortcut)=>typeof s?.id==='string'&&typeof s.name==='string'))throw Error();
            const agent:AgentInfo|undefined=msg.agent;
            if(agent!==undefined&&(!agent||typeof agent.version!=='string'||agent.version.length>32||
              typeof agent.arch!=='string'||!/^[a-z0-9_]{1,16}$/.test(agent.arch)||typeof agent.managed!=='boolean'||
              (agent.managed&&(typeof agent.signer!=='string'||!/^[a-f0-9]{32}$/.test(agent.signer)))))throw Error();
            this.update({phase:'connected',buses:msg.buses,shortcuts:msg.shortcuts,agent});
            return;
          }
          if(this.state.phase!=='connected'||!['terminal','frames','can','shortcut','output','update'].includes(msg.type)||
            (msg.type==='update'&&(typeof msg.state!=='string'||(msg.bytes!==undefined&&!Number.isSafeInteger(msg.bytes))))||
            (msg.type==='output'&&typeof msg.text!=='string'))throw Error();
          this.notify(msg);
        }catch{this.disconnect('Agent 数据格式异常，已断开。');}
      };
    }catch(e){
      if(this.generation===generation)this.disconnect(e instanceof Error&&e.name==='Error'?e.message:offlineHint);
    }
  };
  send=(message:Message|Uint8Array)=>{
    const ws=this.socket;
    if(!ws||this.state.phase!=='connected'||ws.readyState!==WebSocket.OPEN)return false;
    if(ws.bufferedAmount>512*1024){this.disconnect('连接繁忙，已停止发送。');return false;}
    try{
      if(message instanceof Uint8Array){
        for(let i=0;i<message.length;i+=16384)ws.send(message.slice(i,i+16384));
      }else ws.send(JSON.stringify(message));
      return true;
    }catch{this.disconnect('连接已关闭。');return false;}
  };
}

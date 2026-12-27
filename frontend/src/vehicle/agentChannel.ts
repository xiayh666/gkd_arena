import * as Effect from 'effect/Effect';
import {attempt} from '../core/tasks';
import {agentEndpoint,type AgentAddress} from './registry';

export const channelFailure='无法建立 WSS 通道。请核对 Agent 地址和端口、受信任证书与地址是否匹配、当前网页来源是否获准，以及浏览器的本地网络权限。';
export const channelTimeout='Agent 通道未响应。请确认电脑能访问该设备，Agent 正在监听所填端口，防火墙允许连接。';

// Deliberately no send method or credential source. The server validates the
// browser Origin during upgrade. SSH starts only after a separate login frame.
type Channel=Pick<WebSocket,'onopen'|'onclose'|'onerror'|'close'>;
export function checkChannel(address:AgentAddress,open:(url:string)=>Channel){
  const connect=Effect.acquireUseRelease(
    Effect.mapError(attempt(()=>open(agentEndpoint(address))),()=>Error(channelFailure)),
    socket=>Effect.callback<void,Error>(resume=>{
      socket.onopen=()=>resume(Effect.void);
      socket.onerror=socket.onclose=()=>resume(Effect.fail(Error(channelFailure)));
    }),
    socket=>Effect.sync(()=>{
      socket.onopen=socket.onerror=socket.onclose=null;
      socket.close();
    }),
  );
  return Effect.timeoutOrElse(connect,{duration:10_000,orElse:()=>Effect.fail(Error(channelTimeout))});
}

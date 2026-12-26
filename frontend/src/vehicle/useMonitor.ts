import * as Effect from 'effect/Effect';
import {browserDownload} from '../core/browserDownload';
import {attempt, fromPromise, observe, poll} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import {useCallback,useEffect,useRef,useState} from 'react';
import {busName,emptySnapshot,maxFileBytes,parseTrace,Trace,traceLine,validPacket,type Frame} from './can';
import type {CaptureLink} from './simulation';

type State='idle'|'connecting'|'connected'|'stopped'|'replay';
type Replay={file:string;frames:Frame[];invalid:number;duration:number};
const failures:Record<string,string>={
  no_candump:'NUC 上找不到 candump。请在 SSH 终端确认已安装 can-utils。',
  simulation_failed:'仿真 CAN 不可用，请检查场景是否仍在运行、后端是否已更新。',
  browser_failed:'浏览器仿真已中断，请检查所选机器人和场景状态后重新采集。',
  busy:'当前连接已在采集。',
  failed:'采集未启动，请检查 SSH 账户权限。',
  invalid:'请选择 NUC 已开放的总线。',
  disconnected:'采集连接已关闭，已保留最后收到的帧。',
  bus_failed:'NUC 上的 candump 已退出，请检查所选总线是否存在并可读。',
};
export function useMonitor(link:CaptureLink){
  const trace=useRef(new Trace());
  const stream=useRef<{buses:string[];seq:number;ready:boolean}>();
  const held=useRef<Trace>();
  const loading = useTaskSlot();
  const [snapshot,publish]=useState(emptySnapshot);
  const [state,change]=useState<State>('idle');
  const [error,setError]=useState('');
  const [paused,pause]=useState(false);
  const [record,setRecord]=useState<Replay>();
  const [cursor,move]=useState(0);
  const [playing,play]=useState(false);
  const playhead=useRef(0);
  const index=useRef(0);
  const active=state==='connecting'||state==='connected';
  const finish=useCallback((reason='')=>{
    if(!stream.current)return;
    stream.current=undefined;
    change('stopped');pause(false);held.current=undefined;
    publish(trace.current.snapshot(performance.now()));
    setError(reason);
  },[]);
  const stopReplay=useCallback(()=>play(false),[]);
  const stop=useCallback(()=>{
    if(stream.current)link.send({type:'can.stop'});
    finish();
  },[finish,link]);
  useEffect(()=>{
    trace.current=new Trace();held.current=undefined;
    setError('');change('idle');setRecord(undefined);
    pause(false);play(false);publish(emptySnapshot());
    const unsubscribe=link.listen(p=>{
      const current=stream.current;
      if(!current)return;
      if(p.type==='offline'){finish(p.reason?failures.disconnected:'');return;}
      if(p.type==='can'){
        if(p.state==='connected'&&!current.ready){
          current.ready=true;
          held.current=undefined;trace.current=new Trace();
          publish(emptySnapshot());pause(false);change('connected');
          setRecord(undefined);
        }else finish(p.state==='stopped'?'':failures[p.state]??failures.failed);
      }else if(p.type==='frames'){
        const t=trace.current;
        if(!current.ready||!validPacket(p,current.seq)||p.dropped<t.dropped||p.invalid<t.invalid||
          !p.rows.every(f=>current.buses.includes(f.bus))){
          link.send({type:'can.stop'});finish('收到无法验证的采集数据，已停止读取。');return;
        }
        current.seq=p.seq;
        t.dropped=p.dropped;t.invalid=p.invalid;
        const received=performance.now();
        for(const frame of p.rows)t.add(frame,received);
      }
    });
    return ()=>{
      unsubscribe();loading.cancel();
      if(stream.current)link.send({type:'can.stop'});
      stream.current=undefined;
    };
  },[link,finish,loading]);
  useEffect(()=>{
    if(!active)return;
    const tick = Effect.sync(() => {
      if (stream.current?.ready && !held.current) publish(trace.current.snapshot(performance.now()));
    });
    return Effect.runCallback(Effect.delay(poll(tick, 100), 100));
  },[active]);
  const connect=(buses:string[])=>{
    if(stream.current)return;
    if(!buses.length||buses.length>8||buses.some(b=>!busName.test(b))||new Set(buses).size!==buses.length){
      setError('请选择 1 到 8 个有效总线接口。');return;
    }
    if(!link.send({type:'can.start',buses})){setError('当前数据来源暂不可用，请重新选择。');return;}
    loading.cancel();
    stream.current={buses,seq:0,ready:false};
    setError('');change('connecting');play(false);setRecord(undefined);
  };

  function freeze(){
    if(state!=='connected')return;
    if(held.current){held.current=undefined;pause(false);}
    else{
      const copy=new Trace();
      for(const f of trace.current.frames())copy.add(f,0);
      held.current=copy;pause(true);
    }
    publish(trace.current.snapshot(performance.now()));
  }
  function clear(){
    if(record){change('idle');setRecord(undefined);play(false);}
    else if(!stream.current)change('idle');
    trace.current=new Trace();held.current=undefined;
    setError('');pause(false);publish(emptySnapshot());
  }

  const seek=useCallback((ms:number,source:Replay)=>{
    const pos=Math.min(source.duration,Math.max(0,ms));
    if(pos<playhead.current||index.current===0){
      trace.current=new Trace(source.frames.length);
      trace.current.invalid=source.invalid;index.current=0;
    }
    const start=source.frames[0].us;
    while(index.current<source.frames.length){
      const f=source.frames[index.current];
      const t=(f.us-start)/1000;
      if(t>pos)break;
      trace.current.add(f,t);index.current++;
    }
    playhead.current=pos;move(pos);publish(trace.current.snapshot(pos));
    if(pos===source.duration)play(false);
  },[]);
  useEffect(()=>{
    if(!record||!playing)return;
    const start=performance.now()-playhead.current;
    const tick = Effect.sync(() => seek(performance.now() - start, record));
    return Effect.runCallback(Effect.delay(poll(tick, 50), 50));
  },[record,playing,seek]);
  async function openLog(file:File){
    if(stream.current)return;
    const read = Effect.gen(function*() {
      if (file.size > maxFileBytes) return yield* Effect.fail(Error('记录超过 24 MB，请截取一段再打开。'));
      const text = yield* fromPromise(() => file.text());
      const {frames, invalid} = yield* attempt(() => parseTrace(text));
      return {file:file.name, frames, invalid, duration:(frames.at(-1)!.us - frames[0].us) / 1000};
    });
    await loading.start(read, {
      success(source) {
        setError(''); play(false); pause(false); held.current = undefined;
        change('replay'); setRecord(source); index.current = 0; seek(source.duration, source);
      },
      failure: error => setError(error.message || '无法读取日志'),
    }, 'latest');
  }
  function save(){
    const rows=record?.frames??(held.current??trace.current).frames();
    if(!rows.length)return;
    const blob = new Blob([rows.map(traceLine).join('\n') + '\n'], {type:'text/plain'});
    observe(browserDownload(blob, 'arena-can-' + Date.now() + '.log'), {
      success: () => {}, failure: error => setError(error.message),
    });
  }
  return {snapshot,state,error,dismiss:()=>setError(''),active,connect,stop,stopReplay,paused,freeze,clear,openLog,save,
    series:(key:string)=>(held.current??trace.current).series(key),
    record,cursor,playing,scrub:(ms:number)=>{play(false);if(record)seek(ms,record);},
    togglePlay:()=>{if(record&&cursor>=record.duration)seek(0,record);play(!playing);}};
}
export type Monitor=ReturnType<typeof useMonitor>;

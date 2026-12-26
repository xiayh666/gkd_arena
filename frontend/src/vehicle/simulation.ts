import {workspaceResponse} from '../downloads/workspace';
import type {AgentEvent,AgentLink} from './agent';
import {validFrame,type Frame} from './can';

export type CaptureLink=Pick<AgentLink,'listen'|'send'>;
export interface SimTarget {instance:string;generation:string;buses:string[]}

type Batch={cursor:number;rows:Frame[];dropped:number};
const natural=(v:number)=>Number.isSafeInteger(v)&&v>=0;
export function validBatch(data:Batch,previous:number){
  return !!data&&natural(data.cursor)&&data.cursor>0&&natural(data.dropped)&&Array.isArray(data.rows)&&
    data.rows.length<=4096&&data.rows.every(validFrame)&&(!previous?data.rows.length===0:
      data.cursor===previous+data.rows.length+data.dropped);
}

// Pull from the selected robot worker's private vcan observer. Generation and
// cursor are part of every request; two readers never steal frames from each other.
export class SimulationLink implements CaptureLink {
  private listeners=new Set<(e:AgentEvent)=>void>();
  private pending?:AbortController;
  constructor(readonly target?:SimTarget,private readonly response=workspaceResponse){}
  listen=(fn:(e:AgentEvent)=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn);};};
  private emit(e:AgentEvent){for(const listener of this.listeners)listener(e);}
  send:AgentLink['send']=message=>{
    if(message instanceof Uint8Array)return false;
    if(message.type==='can.stop'){
      this.pending?.abort();this.pending=undefined;return true;
    }
    if(message.type!=='can.start'||!this.target||this.pending||message.buses.some(b=>!this.target?.buses.includes(b)))return false;
    const abort=new AbortController();
    this.pending=abort;
    void this.observe(this.target,message.buses,abort);
    return true;
  };
  private async observe(target:SimTarget,buses:string[],job:AbortController){
    const prefix='/api/v1/robots/'+encodeURIComponent(target.instance)+'/can/'+encodeURIComponent(target.generation)+'/';
    let cursor=0,seq=0,dropped=0;
    try{
      while(!job.signal.aborted){
        const start=performance.now();
        const response=await this.response(prefix+cursor,{cache:'no-store',signal:AbortSignal.any([job.signal,AbortSignal.timeout(4500)])});
        if(!response.ok)throw Error();
        const data:Batch=await response.json();
        if(job.signal.aborted)return;
        if(!validBatch(data,cursor))throw Error();
        if(!cursor)this.emit({type:'can',state:'connected'});
        cursor=data.cursor;dropped+=data.dropped;
        const rows=data.rows.filter(f=>buses.includes(f.bus));
        for(let index=0;index<rows.length&&!job.signal.aborted;index+=192)
          this.emit({type:'frames',seq:++seq,dropped,invalid:0,rows:rows.slice(index,index+192)});
        if(!rows.length)this.emit({type:'frames',seq:++seq,dropped,invalid:0,rows:[]});
        const delay=Math.max(0,100-(performance.now()-start));
        if(data.rows.length<4096&&delay)await new Promise(resolve=>window.setTimeout(resolve,delay));
      }
    }catch{
      if(!job.signal.aborted)this.emit({type:'can',state:this.response===workspaceResponse?'simulation_failed':'browser_failed'});
    }finally{if(this.pending===job)this.pending=undefined;}
  }
}

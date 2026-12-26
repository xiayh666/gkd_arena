import * as Effect from 'effect/Effect';
import {fromPromise, observe, withDeadline} from '../core/tasks';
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
  private pending?: () => void;
  constructor(readonly target?:SimTarget,private readonly response=workspaceResponse){}
  listen=(fn:(e:AgentEvent)=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn);};};
  private emit(e:AgentEvent){for(const listener of this.listeners)listener(e);}
  send:AgentLink['send']=message=>{
    if(message instanceof Uint8Array)return false;
    if(message.type==='can.stop'){
      this.pending?.(); this.pending = undefined; return true;
    }
    if(message.type!=='can.start'||!this.target||this.pending||message.buses.some(b=>!this.target?.buses.includes(b)))return false;
    this.pending = observe(this.capture(this.target, message.buses), {
      success: () => { this.pending = undefined; },
      failure: () => {
        this.pending = undefined;
        this.emit({type:'can', state:this.response === workspaceResponse ? 'simulation_failed' : 'browser_failed'});
      },
    });
    return true;
  };

  private capture(target: SimTarget, buses: string[]) {
    const prefix = '/api/v1/robots/' + encodeURIComponent(target.instance) + '/can/' + encodeURIComponent(target.generation) + '/';
    const read = (cursor: number) => withDeadline(fromPromise<Batch>(async signal => {
      const response = await this.response(prefix + cursor, {cache:'no-store', signal});
      if (!response.ok) throw Error('CAN 采集请求失败');
      return response.json();
    }), 4500);
    const emit = (e: AgentEvent) => this.emit(e);
    return Effect.gen(function*() {
      let cursor = 0, seq = 0, dropped = 0;
      while (true) {
        const start = performance.now();
        const data = yield* read(cursor);
        if (!validBatch(data, cursor)) return yield* Effect.fail(Error('收到无效的 CAN 采集数据'));
        if (!cursor) emit({type:'can', state:'connected'});
        cursor = data.cursor;
        dropped += data.dropped;
        const rows = data.rows.filter(frame => buses.includes(frame.bus));
        // Each emission is an interruption point if the consumer stops us.
        for (let i = 0; i < Math.max(1, rows.length); i += 192) {
          yield* Effect.sync(() => emit({type:'frames', seq:++seq, dropped, invalid:0, rows:rows.slice(i, i + 192)}));
        }
        const delay = 100 - (performance.now() - start);
        if (data.rows.length < 4096 && delay > 0) yield* Effect.sleep(delay);
      }
    });
  }
}

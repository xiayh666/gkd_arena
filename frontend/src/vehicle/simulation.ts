import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import type * as Scope from 'effect/Scope';
import {WorkspaceTransport} from '../core/http';
import {fromPromise, withDeadline} from '../core/tasks';
import type {SimResponse} from '../simulation/runtime';
import type {AgentEvent,AgentLink} from './agent';
import {validFrame,type Frame} from './can';

export type CaptureSource = Effect.Effect<CaptureLink, never, WorkspaceTransport | Scope.Scope>;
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
export const openSimulationLink = Effect.fn('Vehicle.openSimulationLink')(function*(
  target: SimTarget | undefined, response: SimResponse, browser = true,
) {
  const listeners = new Set<(event:AgentEvent) => void>();
  const run = yield* FiberHandle.makeRuntime<never>();
  let active: symbol | undefined, closed = false;
  function capture(target: SimTarget, buses: string[], emit: (event: AgentEvent) => void) {
    const prefix = '/api/v1/robots/' + encodeURIComponent(target.instance) + '/can/' + encodeURIComponent(target.generation) + '/';
    const read = (cursor: number) => withDeadline(fromPromise<Batch>(async signal => {
      const reply = await response(prefix + cursor, {cache:'no-store', signal});
      if (!reply.ok) throw Error('CAN 采集请求失败');
      return reply.json();
    }), 4500);
    return Effect.gen(function*() {
      let cursor = 0, seq = 0, dropped = 0;
      while (true) {
        const start = yield* Clock.currentTimeMillis;
        const data = yield* read(cursor);
        if (!validBatch(data, cursor)) return yield* Effect.fail(Error('收到无效的 CAN 采集数据'));
        if (!cursor) yield* Effect.sync(() => emit({type:'can', state:'connected'}));
        cursor = data.cursor;
        dropped += data.dropped;
        const rows = data.rows.filter(frame => buses.includes(frame.bus));
        // Each emission is an interruption point if the consumer stops us.
        for (let i = 0; i < Math.max(1, rows.length); i += 192) {
          yield* Effect.sync(() => emit({type:'frames', seq:++seq, dropped, invalid:0, rows:rows.slice(i, i + 192)}));
        }
        const delay = 100 - ((yield* Clock.currentTimeMillis) - start);
        if (data.rows.length < 4096 && delay > 0) yield* Effect.sleep(delay);
      }
    });
  }
  const send: AgentLink['send'] = message => {
    if (closed || message instanceof Uint8Array) return false;
    if (message.type === 'can.stop') {
      active = undefined;
      run(Effect.void);
      return true;
    }
    if (message.type !== 'can.start' || !target || active || !message.buses.length ||
        message.buses.some(bus => !target.buses.includes(bus))) return false;
    const owner = active = Symbol();
    const emit = (event: AgentEvent) => {
      for (const listener of listeners) if (active === owner) listener(event);
    };
    // Install the handle before a transport can synchronously stop or replace it.
    const job = Effect.andThen(Effect.yieldNow, capture(target, message.buses, emit));
    run(Effect.catch(job, () => Effect.sync(() => {
      if (active !== owner) return;
      active = undefined;
      for (const listener of listeners)
        listener({type:'can', state:browser ? 'browser_failed' : 'simulation_failed'});
    })));
    return true;
  };
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    closed = true;
    active = undefined;
    listeners.clear();
  }));
  return {
    send,
    listen(fn) { if (!closed) listeners.add(fn); return () => { listeners.delete(fn); }; },
  } satisfies CaptureLink;
});

export function simulationSource(target?: SimTarget, response?: SimResponse): CaptureSource {
  if (response) return openSimulationLink(target, response);
  return Effect.flatMap(WorkspaceTransport, transport => openSimulationLink(target, transport.send, false));
}

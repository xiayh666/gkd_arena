import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {listen, subscribe} from '../core/lifetime';
import {offline, type AgentLink, type Status} from './agent';

export class DebugHost extends Context.Service<DebugHost, {
  readonly events: EventTarget;
  readonly link: AgentLink;
}>()('arena/VehicleDebugHost') {}

export interface DebugState {
  readonly status: Status;
  readonly link: AgentLink;
  readonly shortcut?: {id: string; state: string; output: string; stopping?: boolean};
}
export const idleDebug: DebugState = {
  status:offline,
  link:{
    snapshot:() => offline, connect:() => Effect.void, disconnect() {}, send:() => false,
    subscribe:() => () => {}, listen:() => () => {},
  },
};

const makeDebug = Effect.gen(function*() {
  const {events, link} = yield* DebugHost;
  const state = yield* SubscriptionRef.make<DebugState>({link, status:link.snapshot()});
  const current = () => SubscriptionRef.getUnsafe(state);
  const callback = yield* FiberSet.makeRuntime();
  const set = (shortcut?: DebugState['shortcut']) => SubscriptionRef.update(state, value => ({...value, shortcut}));
  const disconnect = Effect.sync(() => link.disconnect());
  const connect = Effect.suspend(() => link.snapshot().phase === 'offline' ? link.connect() : Effect.void);
  const run = Effect.fn('Vehicle.runShortcut')(function*(id: string) {
    const status = link.snapshot();
    if (status.phase !== 'connected' || !status.shortcuts.some(item => item.id === id) ||
        current().shortcut?.state === 'running') return;
    // Reserve the slot before send. A synchronous reply owns the final state.
    const next = {id, state:'running', output:''};
    yield* set(next);
    if (!link.send({type:'shortcut.run', id}) && current().shortcut === next)
      yield* set({...next, state:'failed'});
  });
  const stop = Effect.gen(function*() {
    const previous = current().shortcut;
    if (previous?.state !== 'running' || previous.stopping) return;
    const next = {...previous, stopping:true};
    yield* set(next);
    if (!link.send({type:'shortcut.stop'}) && current().shortcut === next)
      yield* set({...next, state:'failed'});
  });
  yield* Effect.addFinalizer(() => disconnect);
  yield* subscribe(() => link.subscribe(() => {
    const status = link.snapshot();
    callback(SubscriptionRef.update(state, previous => ({link, status,
      shortcut:status.phase === 'connected' ? previous.shortcut : undefined})));
  }));
  yield* subscribe(() => link.listen(event => {
    if (event.type !== 'output' && event.type !== 'shortcut') return;
    callback(SubscriptionRef.update(state, previous => {
      const active = previous.shortcut;
      if (!active || active.state !== 'running') return previous;
      const shortcut = event.type === 'output'
        ? {...active, output:(active.output + event.text).slice(-262144)}
        : {...active, state:event.state};
      return {...previous, shortcut};
    }));
  }));
  yield* listen(events, 'pagehide', () => link.disconnect());
  return {changes:SubscriptionRef.changes(state), snapshot:SubscriptionRef.get(state), connect, disconnect, run, stop};
});
export class DebugSession extends Context.Service<DebugSession, Effect.Success<typeof makeDebug>>()('arena/VehicleDebug') {}
export const debugLayer = Layer.effect(DebugSession, makeDebug);

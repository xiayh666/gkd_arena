import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import type * as Scope from 'effect/Scope';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import {subscribe} from '../core/lifetime';
import type {AgentLink} from './agent';

export interface TerminalView {
  fit(): {cols:number; rows:number} | undefined;
  input(write: (data:Uint8Array) => void, resize: () => void): () => void;
  enable(active: boolean): void;
  write(data:Uint8Array): void;
  clear(): void;
  reset(): void;
  focus(): void;
}
export type TerminalPhase = 'closed' | 'opening' | 'open' | 'closing' | 'failed';

// The remote channel is separate from the shared SSH connection. Only
// explicit user actions can open a terminal or send input to it.
export const openTerminal = Effect.fn('Vehicle.terminal')(function*(
  link: Pick<AgentLink,'listen'|'send'>, surface: Effect.Effect<TerminalView, never, Scope.Scope>,
) {
  const view = yield* surface;
  const phase = yield* SubscriptionRef.make<TerminalPhase>('closed');
  const publish = yield* FiberSet.makeRuntime();
  const current = () => SubscriptionRef.getUnsafe(phase);
  let disposed = false;
  function set(next: TerminalPhase) {
    view.enable(next === 'open');
    publish(SubscriptionRef.set(phase,next));
  }
  function resize() {
    if (disposed) return;
    const size = view.fit();
    if (size && current() === 'open') link.send({type:'terminal.resize', ...size});
  }
  const open = Effect.sync(() => {
    if (disposed || (current() !== 'closed' && current() !== 'failed')) return;
    view.reset();
    const size = view.fit();
    if (!size) return set('failed');
    set('opening');
    if (!link.send({type:'terminal.open', ...size}) && current() === 'opening') set('failed');
  });
  const close = Effect.sync(() => {
    if (disposed || current() !== 'open') return;
    set('closing');
    if (!link.send({type:'terminal.close'}) && current() === 'closing') set('failed');
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    disposed = true;
    if (current() === 'open' || current() === 'opening') link.send({type:'terminal.close'});
  }));
  yield* subscribe(() => link.listen(event => {
    if (disposed) return;
    if (event.type === 'offline') return set('closed');
    if (event.type === 'binary' && current() === 'open') view.write(event.data);
    if (event.type !== 'terminal') return;
    if (event.state === 'open') {
      if (current() !== 'opening') return;
      set('open');
      resize();
      view.focus();
    } else set(event.state === 'failed' ? 'failed' : 'closed');
  }));
  yield* subscribe(() => view.input(data => {
    if (!disposed && current() === 'open') link.send(data);
  }, resize));
  return {
    changes:SubscriptionRef.changes(phase), snapshot:SubscriptionRef.get(phase), open, close,
    clear:Effect.sync(() => { if (!disposed) view.clear(); }),
    focus:Effect.sync(() => { if (!disposed) view.focus(); }),
  };
});
export class TerminalSession extends Context.Service<TerminalSession, Effect.Success<ReturnType<typeof openTerminal>>>()('arena/TerminalSession') {}
export const terminalLayer = (...args: Parameters<typeof openTerminal>) =>
  Layer.effect(TerminalSession, openTerminal(...args));

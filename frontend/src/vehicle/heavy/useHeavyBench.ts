import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {useMemo} from 'react';
import {useService} from '../../ui/useService';
import {browserConnection} from '../browserAgent';
import type {Nuc} from '../registry';
import {HeavySession, idleHeavy, openHeavy, type HeavyState} from './session';

export type {HeavySnapshot} from './protocol';
export interface HeavyBench extends HeavyState {
  readonly canCheck: boolean;
  readonly canClaim: boolean;
  readonly canSend: boolean;
  check(): void;
  claim(): void;
  send(joints: readonly number[]): boolean;
  release(): void;
}

const changes = Effect.map(HeavySession, session => session.changes);
const check = Effect.flatMap(HeavySession, session => session.check);
const release = Effect.flatMap(HeavySession, session => session.release);

function browserBench(scope: string, device: Nuc) {
  return Layer.effect(HeavySession, Effect.flatMap(browserConnection(scope, {...device}), link => openHeavy({
    link, events:window, page:document, foreground:() => !document.hidden && document.hasFocus(),
    now:() => performance.now(),
    schedule(fn, ms) {
      const timer = window.setTimeout(fn, ms);
      return () => window.clearTimeout(timer);
    },
  })));
}

export function useHeavyBench(scope: string, device: Nuc | undefined, visible: boolean): HeavyBench {
  const layer = useMemo(() => visible && device && scope ? browserBench(scope, device) : null,
    [visible, scope, device?.id, device?.host, device?.port, device?.user, device?.revision]);
  const {ready, state, dispatch, access} = useService(layer, changes, idleHeavy);
  const run = state.snapshot?.run;
  const canClaim = ready && state.phase === 'checked' && state.snapshot?.phase === 'waiting';
  const canSend = ready && state.phase === 'leased' && state.snapshot?.phase === 'active';
  return {
    ...state, canCheck:ready && (state.phase === 'idle' || state.phase === 'closed'), canClaim, canSend,
    check:() => dispatch(check),
    claim:() => { if (canClaim && run) dispatch(Effect.flatMap(HeavySession, s => s.claim(run))); },
    send:joints => !!(canSend && run && access(Effect.flatMap(HeavySession, s => s.send(run, joints)))),
    release:() => dispatch(release),
  };
}

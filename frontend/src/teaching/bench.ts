import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberSet from 'effect/FiberSet';
import {latestWrites} from '../core/latestWrites';
import {subscribe} from '../core/lifetime';
import {fromPromise, withDeadline} from '../core/tasks';

type MotionPath = '/speed' | '/acceleration';
type Body = string | number | (number | null)[];
type Path = MotionPath | '/align' | '/target' | '/control' | '/sample' | '/reset' | '/stop' | '/heartbeat';
export type BenchSend = (path: Path, body?: Body) => Effect.Effect<void, Error>;

export const benchPost: BenchSend = (path, body) => fromPromise(async signal => {
  const response = await fetch(path, {
    method:'POST', headers:{'X-Arm-Control':'1'}, body:JSON.stringify(body), signal,
  });
  if (!response.ok) throw Error('台架请求失败');
});

export function motionSettings(path: MotionPath, reject: () => void, send: BenchSend = benchPost) {
  return latestWrites((value: number) => send(path, value), reject);
}

interface Feedback {
  busy(active: boolean): void;
  lost(): void;
}
interface Result {
  success?(): void;
  failure(): void;
}

// Only the dedicated bench view creates this scope. It does not send a
// command on mount, retry a rejected command, or start on a state read.
export function openBench(send: BenchSend, feedback: Feedback) {
  return Effect.gen(function*() {
    const command = yield* FiberHandle.makeRuntime<never>();
    const pulse = yield* FiberSet.makeRuntime();
    let generation = 0, sending = false, pending = false;
    const busy = (value: boolean) => { pending = value; feedback.busy(value); };
    function issue(path: '/target' | '/control' | '/sample' | '/reset' | '/align', body: Body | undefined,
                   result: Result) {
      if (pending) return;
      const owner = generation;
      busy(true);
      command(Effect.match(send(path, body), {
        onSuccess: () => {
          if (owner !== generation) return;
          if (path !== '/align') sending = true;
          busy(false);
          result.success?.();
        },
        onFailure: () => {
          if (owner !== generation) return;
          busy(false);
          result.failure();
        },
      }));
    }

    function disable(result: Result) {
      sending = false;
      const owner = ++generation;
      busy(true);
      // Preserve an explicit stop even when closing the dialog immediately.
      command(Effect.match(Effect.uninterruptible(withDeadline(send('/stop'), 5000)), {
        onSuccess: () => { if (owner === generation) { busy(false); result.success?.(); } },
        onFailure: () => { if (owner === generation) { busy(false); result.failure(); } },
      }));
    }
    yield* subscribe(() => {
      const timer = setInterval(() => {
        if (!sending) return;
        const owner = generation;
        pulse(Effect.catch(send('/heartbeat'), () => Effect.sync(() => {
          if (owner !== generation || !sending) return;
          sending = false;
          generation++;
          busy(false);
          feedback.lost();
        })));
      }, 150);
      return () => { sending = false; generation++; clearInterval(timer); };
    });
    return {
      align: (axis: number, angle: number | null, raw: number, result: Result) =>
        issue('/align', [axis, angle, raw], result),
      control: (action: string, result: Result) => issue('/control', action, result),
      target: (q: number[], result: Result) => issue('/target', q, result),
      calibrate: (action: 'sample' | 'reset', result: Result) =>
        issue(action === 'sample' ? '/sample' : '/reset', undefined, result),
      disable,
    };
  });
}
export type Bench = Effect.Success<ReturnType<typeof openBench>>;

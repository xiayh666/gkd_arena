import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import type {AgentEvent, AgentLink} from '@/vehicle/agent';
import {openTerminal, type TerminalView} from '@/vehicle/terminal';

function fixture() {
  let emit!: (event:AgentEvent) => void;
  let input!: (data:Uint8Array) => void;
  const unsubscribe = vi.fn(), release = vi.fn(), dispose = vi.fn();
  const messages:string[] = [];
  const link:Pick<AgentLink, 'listen'|'send'> = {
    listen(fn) { emit = fn; return unsubscribe; },
    send(data) {
      const name = data instanceof Uint8Array ? 'binary' : data.type;
      messages.push(name);
      if (name === 'terminal.open') emit({type:'terminal',state:'open'});
      return true;
    }
  };
  const view: TerminalView = {
    fit:() => ({cols:80, rows:30}),
    input(write) { input = write; return release; },
    enable:vi.fn(), write:vi.fn(), clear:vi.fn(), reset:vi.fn(), focus:vi.fn(),
  };
  const open = openTerminal(link, Effect.acquireRelease(Effect.succeed(view), () => Effect.sync(dispose)));
  return {open, messages, view, unsubscribe, release, dispose,
    input:() => input(new Uint8Array(0)), emit:(event:AgentEvent) => emit(event)};
}

test('the terminal handles immediate acknowledgements and allows input only for the active channel',async()=>{
  const f = fixture();
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const terminal = yield* f.open;
    f.input();
    expect(f.messages).toEqual([]);
    yield* terminal.open;
    yield* terminal.open;
    expect(yield* terminal.snapshot).toBe('open');
    f.input();
    yield* terminal.close;
    yield* terminal.close;
    f.input();
    expect(yield* terminal.snapshot).toBe('closing');
    expect(f.messages).toEqual(['terminal.open','terminal.resize','binary','terminal.close']);
  })));
  f.input();
  f.emit({type:'binary', data:new Uint8Array(0)});
  expect(f.view.write).not.toHaveBeenCalled();
  expect(f.messages).toHaveLength(4);
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.dispose).toHaveBeenCalledOnce();
});

test('leaving an open terminal closes its own channel exactly once', async()=>{
  const f = fixture();
  await Effect.runPromise(Effect.scoped(Effect.flatMap(f.open, terminal => terminal.open)));
  expect(f.messages).toEqual(['terminal.open','terminal.resize','terminal.close']);
});

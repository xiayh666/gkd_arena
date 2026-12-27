import {afterEach, expect, test, vi} from 'vitest';
import {groupLines, SimulationConsole} from '@/simulation/console';

afterEach(() => {vi.useRealTimers();});

test('recognises ANSI RoboCtrl levels and groups only immediate repetitions from one source', () => {
  const logs = new SimulationConsole();
  const raw = '[07:00:43.123000] [WARN] [drive]: CAN 2';
  logs.append('a','stdout',raw);
  logs.append('a','stdout','[07:00:44.123000] \x1b[33m[WARN]\x1b[0m [drive]: CAN 2');
  logs.append('a','stdout',raw.replace('CAN 2','CAN 3'));
  logs.append('a','stdout',raw.replace('drive','arm'));
  logs.append('a','stderr',raw);
  logs.append('a','stdout',raw);
  logs.append('b','stdout',raw);
  logs.append('a','stdout',raw);
  logs.append('a','warning',raw);
  logs.append('a','warning',raw);
  logs.append('a','stdout',raw);
  logs.append('a','stdout',raw.replace('WARN','DEBUG'));
  logs.append('a','stdout',raw);
  logs.append('a','stdout',raw.replace('WARN','ERROR'));
  logs.append('a','stderr','[ INFO ] normal');
  logs.append('a','stderr','untagged error');
  const {output, diagnostics} = logs.snapshot();
  expect(groupLines(output).map(rows => rows.length)).toEqual([2,...Array(output.length - 2).fill(1)]);
  expect(groupLines(diagnostics)).toHaveLength(1);
  expect(output.slice(-6).map(row => row.level)).toEqual(['warn','debug','warn','error','info','error']);
  const filtered = output.filter(line => line.robot === 'a' && line.stream === 'stdout' && line.text === raw);
  expect(groupLines(filtered)).toHaveLength(filtered.length);
  expect(output[1].text).toContain('\x1b[33m');
});

test('a long burst keeps its count even as the oldest raw records leave the bounded buffer', () => {
  const logs = new SimulationConsole();
  for (let i = 0; i < 1001; i++) logs.append('a','stdout','same');
  const {output, discarded} = logs.snapshot();
  expect(groupLines(output)).toHaveLength(1);
  expect(output.at(-1)?.repeat).toBe(1001);
  expect(discarded.output).toBe(501);
  logs.append('a','stdout','other');
  expect(logs.snapshot().output.at(-1)?.repeat).toBe(1);
});

test('ANSI attributes cross line boundaries only for the same controller and stream', () => {
  const logs = new SimulationConsole();
  logs.append('left', 'stdout', '\x1b[1;31mred');
  logs.append('left', 'stderr', 'independent stream');
  logs.append('right', 'stdout', 'independent instance');
  logs.append('left', 'stdout', 'still red\x1b[0m plain');
  logs.append('left', 'stdout', '\x1b[38;5;196mindexed\x1b[38;2;1;2;3mRGB');
  const [first, second, third, fourth, fifth] = logs.snapshot().output;
  expect(first.spans).toEqual([{text:'red',style:{fontWeight:700,color:'#b3261e'}}]);
  expect(second.spans[0].style).toEqual({});
  expect(third.spans[0].style).toEqual({});
  expect(fourth.spans).toEqual([
    {text:'still red',style:first.spans[0].style}, {text:' plain',style:{}},
  ]);
  expect(fifth.spans.map(span => span.style.color)).toEqual(['rgb(255,0,0)','rgb(1,2,3)']);
});

test('preserves complete lines and gives controller output and diagnostics independent history limits', () => {
  const logs = new SimulationConsole();
  const text = ' '.repeat(4095) + '🦾\t末尾\x1b[0m';
  logs.append('robot', 'stdout', text);
  const previous = logs.snapshot();
  expect(logs.snapshot()).toBe(previous);
  for (let i=0; i<501; i++) logs.append('robot','warning','warning ' + i);
  const next = logs.snapshot();
  expect(previous.diagnostics).toHaveLength(0);
  expect(next.output[0].text).toBe(text);
  expect(next.diagnostics).toHaveLength(500);
  expect(next.discarded).toEqual({output:0, diagnostics:1});
  for (let i=0; i<500; i++) logs.append('robot','stderr','error ' + i);
  expect(logs.snapshot().discarded).toEqual({output:1, diagnostics:1});
  expect(logs.snapshot().output[0].text).toBe('error 0');
});

test('coalesces bursts, flushes terminal lines on close and cancels timers on unsubscribe', () => {
  vi.useFakeTimers();
  const logs = new SimulationConsole();
  const changed = vi.fn();
  const leave = logs.subscribe(changed);
  for (let i=0; i<50; i++) logs.append('a','stdout',String(i));
  expect(changed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(50);
  expect(changed).toHaveBeenCalledOnce();
  logs.append('a','stderr','last');
  leave();
  vi.advanceTimersByTime(100);
  expect(changed).toHaveBeenCalledOnce();
  expect(logs.snapshot().output.at(-1)?.text).toBe('last');
  logs.subscribe(changed);
  logs.append('a','stderr','terminal');
  logs.close();
  logs.append('a','stderr','late');
  vi.advanceTimersByTime(100);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(logs.snapshot().output.at(-1)?.text).toBe('terminal');
});

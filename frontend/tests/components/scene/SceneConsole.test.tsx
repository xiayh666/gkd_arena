import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '../../fixtures/render';
import SceneConsole from '@/scene/SceneConsole';
import {SimulationConsole} from '@/simulation/console';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('idle consoles show only the empty state, silent runs still allow a lower threshold', async () => {
  const {rerender} = render(<SceneConsole issues={[]} offline={false}/>);
  expect(screen.getByText('空空如也~')).toBeVisible();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  const logs = new SimulationConsole(undefined, 'error');
  rerender(<SceneConsole issues={[]} offline={false} logs={logs}/>);
  const picker = screen.getByRole('combobox',{name:'日志级别'});
  expect(picker).toHaveTextContent('ERROR');
  fireEvent.mouseDown(picker);
  fireEvent.click(await screen.findByRole('option',{name:/INFO/}));
  expect(logs.snapshot().level).toBe('info');
  expect(await screen.findByRole('combobox',{name:'日志级别'})).toHaveTextContent('INFO');
});

test('a rerender keeps the selected level and expansion only for the same run', () => {
  const first = new SimulationConsole();
  const next = new SimulationConsole(undefined, 'warn');
  for (const feed of [first, next]) {
    feed.append('a','stderr','failed');
    feed.append('a','stderr','failed');
  }
  const {rerender} = render(<SceneConsole logs={first} issues={[]} offline={false}/>);
  act(() => first.setLogLevel('debug'));
  fireEvent.click(screen.getByText('×2'));
  rerender(<SceneConsole logs={first} issues={[]} offline={false}/>);
  expect(screen.getByRole('combobox',{name:'日志级别'})).toHaveTextContent('DEBUG');
  expect(screen.getAllByText('failed')).toHaveLength(2);
  rerender(<SceneConsole logs={next} issues={[]} offline={false}/>);
  expect(screen.getByRole('combobox',{name:'日志级别'})).toHaveTextContent('WARN');
  expect(screen.getAllByText('failed')).toHaveLength(1);
});

test('subscribes directly to the current run, handles the first line without a frame and unsubscribes on replacement', () => {
  vi.useFakeTimers();
  const logs = new SimulationConsole();
  const {rerender} = render(<SceneConsole issues={[]} offline={false} logs={logs}/>);
  expect(screen.getByText('空空如也~')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  logs.append('infantry-1','stdout','\x1b[31mNoForce\x1b[0m');
  act(() => {vi.advanceTimersByTime(50);});
  expect(screen.queryByText('空空如也~')).toBeNull();
  expect(screen.getByRole('log',{name:'电控输出'})).toHaveTextContent('[stdout · infantry-1] NoForce');
  expect(screen.getByText('NoForce')).toHaveStyle({color:'#b3261e'});
  const replacement = new SimulationConsole();
  rerender(<SceneConsole issues={[]} offline={false} logs={replacement}/>);
  logs.append('infantry-1','stdout','old run');
  act(() => {vi.advanceTimersByTime(50);});
  expect(screen.getByText('空空如也~')).toBeVisible();
  expect(screen.queryByText('old run')).toBeNull();
  replacement.append('scout','stderr','new run');
  act(() => replacement.close());
  expect(screen.getByRole('log')).toHaveTextContent('[stderr · scout] new run');
});

test('separates Arena diagnostics from the original streams and copies only filtered controller text', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', {clipboard:{writeText}, userAgent:navigator.userAgent, platform:navigator.platform});
  const logs = new SimulationConsole();
  logs.append('alpha','warning','遥控帧超时');
  logs.append('beta','stdout','other controller');
  logs.append('alpha','stdout','  \x1b[1;32mready\x1b[0m  ');
  logs.append('alpha','stderr','not ready');
  logs.append('alpha','stdout','');
  logs.append('alpha','stdout','<state>\tOK');
  render(<SceneConsole issues={[{key:'a',name:'alpha',details:['设备反馈中断']}]} offline={false} logs={logs}/>);
  const log = screen.getByRole('log',{name:'电控输出'});
  expect(log).toHaveTextContent('other controller');
  expect(log).toHaveTextContent('not ready');
  expect(log).not.toHaveTextContent(/遥控帧超时|设备反馈中断/);
  fireEvent.mouseDown(screen.getByRole('combobox',{name:'电控实例'}));
  fireEvent.click(await screen.findByRole('option',{name:'alpha'}));
  fireEvent.mouseDown(await screen.findByRole('combobox',{name:'输出流'}));
  fireEvent.click(await screen.findByRole('option',{name:'stdout'}));
  expect(await screen.findByRole('log')).not.toHaveTextContent(/other controller|not ready/);
  fireEvent.click(screen.getByRole('button',{name:'复制电控原文'}));
  await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('  \x1b[1;32mready\x1b[0m  \n\n<state>\tOK'));
  fireEvent.click(screen.getByRole('tab',{name:/Arena 诊断/}));
  const diagnostics = screen.getByRole('log',{name:'Arena 诊断'});
  expect(diagnostics).toHaveTextContent('[alpha] 遥控帧超时');
  expect(diagnostics).toHaveTextContent('alpha · 设备反馈中断');
  expect(diagnostics).not.toHaveTextContent(/stdout|stderr|ready/);
  expect(screen.queryByRole('button',{name:'复制电控原文'})).toBeNull();
});

test('log threshold controls the run and history while repetitions expand and copy verbatim', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', {clipboard:{writeText}, userAgent:navigator.userAgent, platform:navigator.platform});
  const set = vi.fn();
  const logs = new SimulationConsole(set);
  const first = '[01:02:03.005000] \x1b[33m[WARN]\x1b[0m [watchdog]: timeout';
  const second = first.replace('005000', '006000');
  logs.append('a','stdout','[DEBUG] details');
  logs.append('a','stdout',first);
  logs.append('a','stdout',second);
  logs.append('a','stderr','[ERROR] disconnected');
  render(<SceneConsole issues={[]} offline={false} logs={logs}/>);
  expect(screen.getByRole('log')).not.toHaveTextContent('details');
  expect(screen.getByRole('log')).not.toHaveTextContent('006000');
  fireEvent.click(screen.getByText('×2'));
  expect(screen.getByRole('log')).toHaveTextContent('006000');
  fireEvent.click(screen.getByRole('button',{name:/收起重复消息/}));
  fireEvent.click(screen.getByRole('button',{name:'复制电控原文'}));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith([first,second,'[ERROR] disconnected'].join('\n')));
  fireEvent.mouseDown(screen.getByRole('combobox',{name:'日志级别'}));
  fireEvent.click(await screen.findByRole('option',{name:/ERROR/}));
  expect(set).toHaveBeenLastCalledWith('error');
  expect(await screen.findByRole('log')).not.toHaveTextContent('timeout');
  expect(screen.getByRole('log')).toHaveTextContent('disconnected');
  fireEvent.mouseDown(screen.getByRole('combobox',{name:'日志级别'}));
  fireEvent.click(await screen.findByRole('option',{name:/DEBUG/}));
  expect(set).toHaveBeenLastCalledWith('debug');
  expect(await screen.findByRole('log')).toHaveTextContent('details');
  expect(screen.getByText('×2')).toBeVisible();
});

test('diagnostics alone are visible immediately and never appear as controller lines', () => {
  render(<SceneConsole issues={[{key:'a',name:'alpha',details:['启动失败']}]} error="启动失败" offline/>);
  const log = screen.getByRole('log',{name:'Arena 诊断'});
  expect(log).toHaveTextContent('连接已断开');
  expect(log.textContent?.match(/启动失败/g)).toHaveLength(1);
  fireEvent.click(screen.getByRole('tab',{name:'电控输出'}));
  expect(screen.getByText('空空如也~')).toBeVisible();
  expect(screen.queryByRole('log')).toBeNull();
});

test('source tabs retain keyboard focus, associate their panels and count diagnostics separately', async () => {
  const logs = new SimulationConsole();
  logs.append('alpha','stdout','controller ready');
  logs.append('alpha','warning','frame dropped');
  render(<SceneConsole logs={logs} issues={[]} offline/>);
  const output = screen.getByRole('tab', {name:'电控输出', selected:true});
  const diagnostics = screen.getByRole('tab', {name:/Arena 诊断/, selected:false});
  expect(diagnostics).toHaveTextContent('2');
  expect(output).toHaveAttribute('aria-controls', screen.getByRole('tabpanel').id);
  act(() => output.focus());
  fireEvent.keyDown(output, {key:'ArrowRight'});
  await waitFor(() => expect(diagnostics).toHaveFocus());
  expect(diagnostics).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', diagnostics.id);
  expect(screen.getByRole('log')).toHaveTextContent('frame dropped');
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.keyDown(diagnostics, {key:'ArrowLeft'});
  await waitFor(() => expect(output).toHaveFocus());
  expect(screen.getByRole('log')).toHaveTextContent('controller ready');
});

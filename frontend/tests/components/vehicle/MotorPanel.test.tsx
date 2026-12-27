import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,render,screen} from '../../fixtures/render';
import type {Definition,DeviceModel} from '@/api';
import {bindings} from '@/vehicle/feedback';
import {MotorTrace} from '@/vehicle/motorTrace';
import {idleMonitor} from '@/vehicle/monitor';
import MotorPanel from '@/vehicle/MotorPanel';
import FrameBrowser from '@/vehicle/FrameBrowser';
import type {DebugTools} from '@/vehicle/useDebugTools';
import type {Monitor} from '@/vehicle/useMonitor';

afterEach(cleanup);

function fixture(){
  const model={
    name:'DM_J4310',protocol:'float_velocity',
    parameters:{command_base:512,position_range_rad:12.5,velocity_range_rad_s:30,torque_range_nm:10},
  } as unknown as DeviceModel;
  const robot={motors:[{
    model:model.name,id:1,name:'base',joint:'arm_left_base',bus:'can0',
    drive:{control_mode:'velocity'},feedback:{master_id:17},
  }]} as Definition;
  const mapping=bindings(robot,[model]);
  const trace=new MotorTrace(mapping);
  const v={robot,mapping,selectMotor:vi.fn()} as unknown as DebugTools;
  const connect=vi.fn();
  const monitor=(now:number)=>({
    ...idleMonitor(),origin:'NUC 采集',snapshot:trace.snapshot(now),series:(key:string)=>trace.series(key),connect,
  }) as unknown as Monitor;
  const add=(id:number,data:string,ms:number)=>trace.add({bus:'can0',id,data,us:ms*1000},ms);
  return {v,monitor,connect,add};
}

test('operator sees configuration, observed commands and feedback independently, with no CAN activity',()=>{
  const {v,monitor,connect,add}=fixture();
  add(1,'FFFFFFFFFFFFFFFC',0);
  const view=render(<MotorPanel v={v} monitor={monitor(0)}/>);
  expect(screen.getByText('未观测到')).toBeInTheDocument();
  expect(screen.getByText('暂无反馈')).toBeInTheDocument();
  add(1,'8000800000000800',1);
  add(17,'018000800FFF2119',2);
  add(1,'FFFFFFFFFFFFFFFD',3);
  view.rerender(<MotorPanel v={v} monitor={monitor(3)}/>);
  expect(screen.getByText('装配预设').nextElementSibling).toHaveTextContent('速度');
  expect(screen.getByText(/NUC 采集 · 反馈帧/)).toBeVisible();
  expect(screen.getByText(/协议量程取自装配和型号/)).toHaveTextContent('±10 N·m');
  expect(screen.getByText('最近运动指令').nextElementSibling).toHaveTextContent('MIT · 0x001');
  expect(screen.getByText('反馈状态').nextElementSibling).toHaveTextContent('失能');
  expect(screen.getByRole('button',{name:/反馈力矩.*10\.000 N·m/})).toBeInTheDocument();
  expect(screen.getByRole('button',{name:/线圈温度.*25 °C/})).toBeInTheDocument();
  add(0x7ff,'0100330A',1600);
  add(17,'0100330A02000000',1601);
  view.rerender(<MotorPanel v={v} monitor={monitor(1601)}/>);
  expect(screen.getByText('模式读取应答').nextElementSibling).toHaveTextContent('位置速度');
  expect(screen.getByText('反馈状态').nextElementSibling).toHaveTextContent('反馈过期 · 上次失能');
  expect(screen.getByText('最近运动指令').nextElementSibling).toHaveTextContent('MIT · 0x001 · 过期');
  expect(screen.getByRole('button',{name:/反馈力矩.*10\.000 N·m/})).toBeInTheDocument();
  add(17,'D180008008002119',1602);
  view.rerender(<MotorPanel v={v} monitor={monitor(1602)}/>);
  expect(screen.getByText('反馈状态').nextElementSibling).toHaveTextContent('通信丢失');
  expect(connect).not.toHaveBeenCalled();
});

test('raw CAN details distinguish a possible echo from a correlated write and expose no motion fields',()=>{
  const {v,monitor,connect,add}=fixture();
  const echo='0100550A04000000';
  add(17,echo,0);
  const renderAt=(now:number)=><FrameBrowser robot={v.robot} mapping={v.mapping} monitor={monitor(now)}/>;
  const view=render(renderAt(0));
  expect(screen.getByText(/疑似寄存器应答/)).toBeInTheDocument();
  expect(screen.queryByText('反馈力矩')).toBeNull();
  add(0x7ff,echo,1);
  add(17,echo,2);
  view.rerender(renderAt(2));
  expect(screen.getByText(/寄存器写入回显/)).toBeInTheDocument();
  expect(screen.getByText(/模式写入回显 · 力位混控/)).toBeVisible();
  expect(screen.queryByText('反馈状态')).toBeNull();
  expect(screen.getByText(/can0 011#0100550A04000000/)).toBeInTheDocument();
  expect(screen.queryByText('反馈力矩')).toBeNull();
  expect(connect).not.toHaveBeenCalled();
});

test('CAN command details contain only command targets, and a replay never implies a hardware measurement',()=>{
  const {v,monitor,add}=fixture();
  add(1,'8000800000000FFF',0);
  add(17,'018000800FFF2119',1);
  const record:Monitor={...monitor(1),origin:'本地记录'};
  const view=render(<FrameBrowser robot={v.robot} mapping={v.mapping} monitor={record}/>);
  expect(screen.getByText(/本地记录 · MIT指令/)).toBeVisible();
  expect(screen.getByText('前馈力矩').nextElementSibling).toHaveTextContent('10.000 N·m');
  expect(screen.queryByText('反馈力矩')).toBeNull();
  expect(screen.queryByText('反馈状态')).toBeNull();
  view.rerender(<MotorPanel v={v} monitor={{...monitor(1),origin:'仿真 CAN'}}/>);
  expect(screen.getByText(/仿真 CAN · 反馈帧/)).toBeVisible();
  expect(screen.getByText('反馈状态').nextElementSibling).toHaveTextContent('失能');
  expect(screen.queryByText('前馈力矩')).toBeNull();
});

test('stopping acquisition immediately demotes the last enabled status and command to history',()=>{
  const {v,monitor,add}=fixture();
  add(1,'8000800000000800',1);
  add(17,'118000800FFF2119',2);
  add(0x7ff,'0100330A',3);
  add(17,'0100330A02000000',4);
  render(<MotorPanel v={v} monitor={{...monitor(4),state:'stopped'}}/>);
  expect(screen.getByText('反馈状态').nextElementSibling).toHaveTextContent('已停止 · 上次使能');
  expect(screen.getByText('最近运动指令').nextElementSibling).toHaveTextContent('MIT · 0x001 · 已停止');
  expect(screen.getByText('模式读取应答').nextElementSibling).toHaveTextContent('位置速度 · 已停止');
  expect(screen.getByRole('row',{name:'base'})).toHaveTextContent('上次反馈');
});

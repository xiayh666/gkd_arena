import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import SceneDevices from '@/scene/SceneDevices';
import type {MotorFaultControlsPort} from '@/scene/MotorFaultControls';
import type {RobotEntity} from '@/scene/scene-objects';
import {infantryScene} from '../../fixtures/simulation';

afterEach(cleanup);

function fixture() {
  const {editor, catalog} = infantryScene();
  const instance = editor.draft.robots[0];
  const target: RobotEntity = {
    kind:'robot', key:'practice/infantry-1', id:instance.id, label:instance.id, instance,
    parts:{left:['wheel_left']}, programs:['roboctrl'],
    definition:{
      ...catalog.robots[0],
      can_buses:['drive','spare'],
      motors:[
        {name:'right', bus:'drive', joint:'wheel_fr', model:'M3508', id:4},
        {name:'left', bus:'drive', joint:'wheel_fl', model:'M3508', id:2},
      ],
      electromagnets:[{name:'gripper', bus:'tool', bit:1, command_id:18}],
      imus:[{name:'orientation', serial_port:'serial0'}],
      serial_ports:['serial0','serial1','serial2'],
    },
  };
  const faults: MotorFaultControlsPort = {
    pending:false, states:[], set:vi.fn(async () => {}), reset:vi.fn(async () => {}),
  };
  return {target, focusMotor:vi.fn(), faults};
}

test('groups the selected robot’s devices, sorts by CAN address and preserves unused ports', () => {
  const {target, focusMotor} = fixture();
  render(<SceneDevices target={target} focusMotor={focusMotor}/>);
  const drive = screen.getByRole('list', {name:'CAN · drive'});
  const [first, second] = within(drive).getAllByRole('listitem');
  expect(first).toHaveTextContent('left');
  expect(first).toHaveTextContent('ID 2');
  expect(second).toHaveTextContent('right');
  expect(second).toHaveTextContent('ID 4');
  expect(within(second).queryByRole('button')).toBeNull();
  fireEvent.click(within(first).getByRole('button', {name:'定位电机 left'}));
  expect(focusMotor).toHaveBeenCalledWith('left');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByRole('list', {name:'CAN · spare'})).toHaveTextContent('无挂载设备');
  const magnet = screen.getByRole('list', {name:'CAN · tool'});
  expect(magnet).toHaveTextContent('gripper');
  expect(magnet).toHaveTextContent('电磁铁 · bit 1');
  expect(magnet).toHaveTextContent('ID 18');
  const serial = screen.getByRole('list', {name:'串口'});
  expect(serial).toHaveTextContent('IMU');
  expect(serial).toHaveTextContent('遥控接收器');
  expect(serial).toHaveTextContent('serial2');
  expect(serial).toHaveTextContent('未分配');
});

test('reveals a motor selected externally, including a repeated focus request on the same motor', () => {
  const props = fixture();
  const {rerender} = render(<SceneDevices {...props}/>);
  const group = screen.getByRole('button', {name:/CAN · drive/});
  fireEvent.click(group);
  expect(group).toHaveAttribute('aria-expanded','false');
  expect(screen.queryByRole('button', {name:'选择电机 right'})).toBeNull();
  rerender(<SceneDevices {...props} motor="right" focusRequest={1}/>);
  expect(group).toHaveAttribute('aria-expanded','true');
  expect(screen.getByRole('button',{name:'选择电机 right'})).toHaveAttribute('aria-pressed','true');
  fireEvent.click(group);
  expect(group).toHaveAttribute('aria-expanded','false');
  rerender(<SceneDevices {...props} motor="right" focusRequest={2}/>);
  expect(group).toHaveAttribute('aria-expanded','true');
  const next = {...props.target, key:'practice/scout', id:'scout'};
  rerender(<SceneDevices {...props} target={next}/>);
  expect(screen.queryByRole('combobox')).toBeNull();
});

test('scopes fault indicators to the instance and sends commands only for the selected motor', async () => {
  const props = fixture();
  const {target, faults, focusMotor} = props;
  faults.states = [
    {robot:'other', motor:'right', fault:'powerLoss'},
    {robot:target.id, motor:'left', fault:'frameError'},
  ];
  const {rerender} = render(<SceneDevices {...props}/>);
  const bus = screen.getByRole('region', {name:'CAN · drive'});
  expect(bus).toHaveTextContent('1 项故障');
  expect(bus).toHaveTextContent('模拟通讯错误');
  expect(bus).not.toHaveTextContent('模拟断电');
  fireEvent.click(screen.getByRole('button',{name:'选择电机 right'}));
  expect(focusMotor).toHaveBeenCalledWith('right');
  expect(faults.set).not.toHaveBeenCalled();
  rerender(<SceneDevices {...props} motor="right"/>);
  const select = screen.getByRole('combobox', {name:'电机仿真故障'});
  expect(select).toHaveTextContent('无模拟故障');
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByRole('option', {name:'模拟通讯中断'}));
  expect(faults.set).toHaveBeenCalledWith(target.id, 'right', 'communicationLoss');
  fireEvent.click(screen.getByRole('button', {name:'清除全部模拟故障'}));
  expect(faults.reset).toHaveBeenCalledOnce();
  rerender(<SceneDevices {...props} motor="left" faults={{...faults, pending:true}}/>);
  expect(screen.getByRole('combobox', {name:'电机仿真故障'})).toHaveAttribute('aria-disabled','true');
  expect(screen.getByRole('button', {name:'清除全部模拟故障'})).toBeDisabled();
  rerender(<SceneDevices {...props} motor="left" faults={{...faults, states:[]}}/>);
  expect(bus).not.toHaveTextContent('项故障');
  expect(screen.queryByRole('button',{name:'清除全部模拟故障'})).toBeNull();
});

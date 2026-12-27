import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen} from '../../fixtures/render';
import {fk} from '@/teaching/arm-se3';
import type {ArmViewProps} from '@/teaching/ArmView';
import BenchEditor from '@/vehicle/heavy/BenchEditor';
import {jointStep, type HeavySnapshot} from '@/vehicle/heavy/protocol';
import {referenceLimits} from '@/vehicle/heavy/preview';

afterEach(cleanup);

const feedback:HeavySnapshot = {
  protocol:'heavy-left-v1',run:'1'.repeat(32),phase:'active',message:'',limits:referenceLimits,
  joints:[0,200*jointStep,300*jointStep,0], velocities:[0,0,0,0], ageMs:2,
};
const button = (name:string) => screen.getByRole('button',{name});
const xyz = () => fireEvent.click(screen.getByRole('tab',{name:'末端 XYZ'}));

function fixture() {
  let current:ArmViewProps;
  function Model(props:ArmViewProps) {
    current = props;
    return <div>三维组件</div>;
  }
  const send = vi.fn(() => true);
  const editor = (key:string, embedded=false) =>
    <BenchEditor draftKey={key} scene={Model} allowScene={key === 'offline'} embedded={embedded} releasing={false}
      {...(key === 'offline' ? {} : {feedback,limits:feedback.limits, execute:send})}>{null}</BenchEditor>;
  return {send,editor,scene:()=>current};
}

test('a prepared view keeps its camera across runs, while old drags and previews expire', () => {
  const {scene,send,editor} = fixture();
  const view = render(editor('offline'));
  expect(screen.queryByText('三维组件')).toBeNull();
  fireEvent.click(button('查看三维'));
  act(() => scene().onAvailability?.('ready'));
  const model = screen.getByText('三维组件');
  view.rerender(editor('first'));
  expect(screen.getByText('三维组件')).toBe(model);
  expect(scene().disabled).toBe(true);
  const previousField = screen.getByLabelText('基座目标（度）');
  view.rerender(editor('first-ready'));
  expect(previousField.isConnected).toBe(false);
  expect(screen.getByText('三维组件')).toBe(model);
  xyz();
  expect(scene().disabled).toBe(false);
  const drag = scene().onMove;
  const goal = fk([6*jointStep,200*jointStep,300*jointStep,0]);
  act(() => drag(goal));
  expect(button('执行目标')).toBeEnabled();
  expect(send).not.toHaveBeenCalled();
  view.rerender(editor('second'));
  xyz();
  act(() => drag(goal));
  expect(button('执行目标')).toBeDisabled();
  act(() => scene().onMove(goal));
  fireEvent.click(button('执行目标'));
  expect(send).toHaveBeenCalledOnce();
  expect(button('执行目标')).toBeDisabled();
  fireEvent.click(button('查看投影'));
  expect(screen.getByRole('img',{name:'左臂俯视图'})).toBeVisible();
  expect(button('查看三维')).toBeDisabled();
});

test('an unfinished model cannot start loading during an active lease', () => {
  const {editor,send} = fixture();
  const view = render(editor('offline'));
  fireEvent.click(button('查看三维'));
  expect(screen.getByText('三维组件')).toBeVisible();
  view.rerender(editor('first'));
  expect(screen.queryByText('三维组件')).toBeNull();
  expect(button('查看三维')).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});

test('the standalone preview has no control actions and provides projections without WebGL', () => {
  const {scene,editor} = fixture();
  render(editor('offline',true));
  expect(screen.queryByRole('button',{name:/执行目标|停止并释放|检查台架/})).toBeNull();
  act(() => scene().onAvailability?.('unavailable'));
  expect(screen.getByRole('img',{name:'左臂侧视图'})).toBeVisible();
  expect(screen.getByText(/已切换到投影/)).toBeVisible();
  expect(button('重置预览')).toBeEnabled();
});

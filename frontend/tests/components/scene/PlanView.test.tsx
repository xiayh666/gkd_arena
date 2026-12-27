import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {PlanView} from '@/simulation/PlanView';
import type {LiveView, SimulationFrame} from '@/simulation/runtime';

afterEach(cleanup);

test('following a scaled robot keeps the free head in world coordinates and selectable', () => {
  let publish!: (frame: SimulationFrame) => void;
  const unsubscribe = vi.fn(), onSelect = vi.fn();
  const simulation: LiveView = {subscribe:receive => { publish = receive; return unsubscribe; }};
  const {unmount} = render(<PlanView simulation={simulation} instances={[
    {id:'r', template:'heavy', translation_m:[0,0,0], yaw_rad:0, scale:[2,2,2], programs:null},
  ]} selected="r" objects={[]} field={false} follow onSelect={onSelect}/>);
  act(() => publish({ms:10, contacts:0, paused:false, poses:[
    {id:'r', base:[2,3,0,1,0,0,0], head:[4,5,1,1,0,0,0]},
  ]}));
  const view = screen.getByRole('img', {name:'场景平面图'});
  expect(view).toHaveAttribute('viewBox','-2 -6 8 6');
  const head = view.querySelector('circle[cx]')!;
  expect(head).toHaveAttribute('cx','4');
  expect(head).toHaveAttribute('cy','-5');
  expect(head).toHaveAttribute('r','0.24');
  fireEvent.click(head);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('r');
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

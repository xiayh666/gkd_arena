import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import GroundFrictionField from '@/scene/GroundFrictionField';

afterEach(cleanup);
test('keeps a partially entered decimal and commits the value on blur', ()=>{
  const change=vi.fn();
  render(<GroundFrictionField value={null} disabled={false} onChange={change}/>);
  const field=screen.getByRole('textbox', {name:'驱动摩擦系数'});
  fireEvent.change(field,{target:{value:'0'}});
  fireEvent.change(field,{target:{value:'0.'}});
  expect(field).toHaveValue('0.');
  fireEvent.change(field,{target:{value:'0.8'}});
  fireEvent.blur(field);
  expect(change).toHaveBeenCalledWith(.8);
});

test('rolling resistance accepts zero and rejects values over its bound', ()=>{
  const change=vi.fn();
  render(<GroundFrictionField label="滚动阻力系数" maximum={1} value={null} disabled={false} onChange={change}/>);
  const field=screen.getByRole('textbox', {name:'滚动阻力系数'});
  fireEvent.change(field,{target:{value:'0'}});fireEvent.blur(field);
  expect(change).toHaveBeenCalledWith(0);
  fireEvent.change(field,{target:{value:'1.1'}});fireEvent.blur(field);
  expect(screen.getByText('请输入 0 至 1 之间的数值')).toBeTruthy();
  expect(change).toHaveBeenCalledTimes(1);
});

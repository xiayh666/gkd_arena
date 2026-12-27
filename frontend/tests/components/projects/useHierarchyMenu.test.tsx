import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {useHierarchyMenu} from '@/projects/useHierarchyMenu';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {cleanup(); vi.useRealTimers();});

function Panel({open, scope='scene'}:{open:()=>void; scope?:string}) {
  return <div data-testid="panel" {...useHierarchyMenu(scope, open)}>
    <button data-hierarchy-target="robot-1">robot-1</button>
    <input aria-label="重命名"/>
  </div>;
}

function touch(element:HTMLElement, type:string, x=30) {
  const event = new MouseEvent(type, {bubbles:true, clientX:x, clientY:50});
  Object.assign(event, {pointerType:'touch', isPrimary:true});
  fireEvent(element, event);
}

test('long press opens the row or empty area once, even if the browser also emits contextmenu', () => {
  const open = vi.fn();
  render(<Panel open={open}/>);
  const button = screen.getByRole('button');
  touch(button, 'pointerdown');
  act(() => vi.advanceTimersByTime(500));
  fireEvent.contextMenu(button);
  expect(open).toHaveBeenCalledExactlyOnceWith({target:'robot-1', left:30, top:50});
  const panel = screen.getByTestId('panel');
  touch(panel, 'pointerdown');
  act(() => vi.advanceTimersByTime(500));
  expect(open).toHaveBeenLastCalledWith({target:null, left:30, top:50});
});

test('scrolling, tapping, editing and scene changes cancel pending touch menus', () => {
  const open = vi.fn();
  const {rerender} = render(<Panel open={open}/>);
  const row = screen.getByRole('button');
  touch(row, 'pointerdown');
  touch(row, 'pointermove', 50);
  act(() => vi.advanceTimersByTime(500));
  touch(row, 'pointerdown');
  touch(row, 'pointerup');
  act(() => vi.advanceTimersByTime(500));
  touch(screen.getByRole('textbox'), 'pointerdown');
  act(() => vi.advanceTimersByTime(500));
  touch(row, 'pointerdown');
  rerender(<Panel open={open} scope="another"/>);
  act(() => vi.advanceTimersByTime(500));
  expect(open).not.toHaveBeenCalled();
});

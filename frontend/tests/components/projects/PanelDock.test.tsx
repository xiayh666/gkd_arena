import {afterEach, expect, test} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {Model} from 'flexlayout-react';
import {defaultLayout} from '@/projects/editor-layout';
import PanelDock from '@/ui/PanelDock';

afterEach(cleanup);

test('clicking inside a dock activates its group even when the control owns the pointer event', () => {
  const model = Model.fromJson(defaultLayout());
  render(<PanelDock label="工作区" model={model} factory={node =>
    <button onPointerDown={event => event.stopPropagation()}>{'内容 ' + node.getId()}</button>
  }/>);
  fireEvent.pointerDown(screen.getByRole('button', {name:'内容 hierarchy'}));
  expect(model.getActiveTabset()?.getId()).toBe('left');
  fireEvent.pointerDown(screen.getByRole('button', {name:'内容 inspector'}));
  expect(model.getActiveTabset()?.getId()).toBe('right');
  fireEvent.focusIn(screen.getByRole('button', {name:'内容 viewport'}));
  expect(model.getActiveTabset()?.getId()).toBe('center');
});

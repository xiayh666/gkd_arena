import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {Model} from 'flexlayout-react';
import ViewMenu from '@/projects/ViewMenu';
import {defaultLayout, openEditorTab} from '@/projects/editor-layout';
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

test('the teaching entry opens the same dock and reflects its open state', async () => {
  const model = Model.fromJson(defaultLayout());
  const openControl = vi.fn((id: string) => openEditorTab(model, id));
  render(<ViewMenu layout={model} scene={{supported:['teaching'], openControl, resetLayout:vi.fn()}}/>);
  const openMenu = () => fireEvent.click(screen.getByRole('button', {name:'视图'}));
  const teaching = () => screen.findByRole('menuitem', {name:'示教执行'});
  openMenu();
  const entry = await teaching();
  expect(entry).toHaveAttribute('aria-description', '未打开');
  fireEvent.click(entry);
  expect(openControl).toHaveBeenCalledWith('teaching');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  openMenu();
  expect(await teaching()).toHaveAttribute('aria-description', '已打开');
});

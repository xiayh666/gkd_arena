import {useState, type ComponentProps} from 'react';
import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import SceneSelector from '@/scene/SceneSelector';
import {menuDevice} from '../../fixtures/menu';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const scenes = [
  {key:'first', id:'demo-scene'}, {key:'second', id:'other'},
  ...Array.from({length:5}, (_, i) => ({key:'scene-' + i, id:'Scene ' + i})),
];

function setup(options: Partial<ComponentProps<typeof SceneSelector>> = {}) {
  const calls = {
    onSelect:vi.fn(), onCreate:vi.fn(), onRefresh:vi.fn(), onValidate:vi.fn(), onDiscard:vi.fn(),
    onLoad:vi.fn(), onImport:vi.fn(), onExport:vi.fn(),
  };
  function Harness() {
    const [open, setOpen] = useState(false);
    return <SceneSelector open={open} currentKey="first" currentName="demo-scene" scenes={scenes.slice(0, 2)}
      busy={false} dirty={false} onOpen={() => setOpen(true)} onClose={() => setOpen(false)}
      {...calls} {...options}/>;
  }
  render(<Harness/>);
  const trigger = screen.getByRole('button', {name:'场景'});
  const show = async () => {
    fireEvent.click(trigger);
    return within(await screen.findByRole('dialog', {name:'场景管理'}));
  };
  return {trigger, show, ...calls};
}

test('a compact list marks the current scene, keeps creation in the footer and closes on refresh', async () => {
  const {show, trigger, onRefresh, onCreate} = setup({scenes:scenes.slice(0, 6), onImport:undefined});
  const panel = await show();
  expect(panel.queryByLabelText('搜索场景')).toBeNull();
  expect(panel.getByRole('button', {name:'demo-scene'})).toHaveAttribute('aria-current', 'true');
  const add = panel.getByRole('button', {name:'新建场景'});
  expect(add.closest('footer')?.previousElementSibling).toBe(panel.getByRole('list', {name:'场景列表'}));
  fireEvent.click(panel.getByRole('button', {name:'刷新项目'}));
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click((await show()).getByRole('button', {name:'新建场景'}));
  expect(onCreate).toHaveBeenCalledWith();
});

test('a context menu preserves the search, and copying another scene does not select or validate it', async () => {
  const {show, onCreate, onSelect} = setup({scenes});
  const panel = await show();
  const search = panel.getByLabelText('搜索场景');
  fireEvent.change(search, {target:{value:'missing'}});
  expect(panel.getByText('没有匹配的场景')).toBeInTheDocument();
  fireEvent.change(search, {target:{value:' OTHER '}});
  expect(panel.queryByRole('button', {name:'demo-scene'})).toBeNull();
  fireEvent.contextMenu(panel.getByRole('button', {name:'other'}), {clientX:80, clientY:120});
  const menu = await screen.findByRole('menu', {name:'项目场景操作'});
  expect(within(menu).queryByRole('menuitem', {name:'校验场景'})).toBeNull();
  expect(within(menu).queryByRole('menuitem', {name:'导出场景'})).toBeNull();
  fireEvent.keyDown(menu, {key:'Escape'});
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(search).toHaveValue(' OTHER ');
  fireEvent.click(panel.getByRole('button', {name:'管理场景 other'}));
  fireEvent.click(await screen.findByRole('menuitem', {name:'复制为新场景'}));
  expect(onCreate).toHaveBeenCalledExactlyOnceWith('second');
  expect(onSelect).not.toHaveBeenCalled();
});

test('narrow scene actions replace the picker and back returns to the filtered row', async () => {
  menuDevice();
  const {show, onCreate, onSelect, trigger} = setup({scenes});
  const panel = await show();
  fireEvent.change(panel.getByLabelText('搜索场景'), {target:{value:'oth'}});
  const manage = () => panel.getByRole('button', {name:'管理场景 other'});
  fireEvent.click(manage());
  expect(panel.queryByRole('list')).toBeNull();
  expect(panel.getByRole('menu', {name:'项目场景操作'})).toBeVisible();
  expect(panel.getByRole('menuitem', {name:'复制为新场景'})).toHaveFocus();
  fireEvent.click(panel.getByRole('menuitem', {name:'返回'}));
  expect(panel.getByLabelText('搜索场景')).toHaveValue('oth');
  expect(manage()).toHaveFocus();
  fireEvent.contextMenu(panel.getByRole('button', {name:'other'}));
  fireEvent.keyDown(panel.getByRole('menu'), {key:'Escape'});
  expect(manage()).toHaveFocus();
  expect(trigger).toHaveAttribute('aria-expanded','true');
  fireEvent.click(manage());
  fireEvent.click(panel.getByRole('menuitem', {name:'复制为新场景'}));
  expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(onCreate).toHaveBeenCalledExactlyOnceWith('second');
  expect(onSelect).not.toHaveBeenCalled();
});

test('selecting a scene opens its document without issuing a runtime load', async () => {
  const {show, onSelect, onLoad, trigger} = setup();
  fireEvent.click((await show()).getByRole('button', {name:'other'}));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('second');
  expect(onLoad).not.toHaveBeenCalled();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('loading another scene sends its key without opening its document first', async () => {
  const {show, onLoad, onSelect} = setup();
  fireEvent.click((await show()).getByRole('button', {name:'管理场景 other'}));
  fireEvent.click(await screen.findByRole('menuitem', {name:'加载场景'}));
  expect(onLoad).toHaveBeenCalledExactlyOnceWith('second');
  expect(onSelect).not.toHaveBeenCalled();
});

test('offline import stays in the footer and export applies only to the current scene', async () => {
  const {show, onImport, onExport} = setup({onLoad:undefined});
  const panel = await show();
  const upload = panel.getByRole('button', {name:'导入场景'});
  expect(upload.closest('footer')).not.toBeNull();
  fireEvent.click(upload);
  expect(onImport).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click((await show()).getByRole('button', {name:'管理场景 demo-scene'}));
  const save = await screen.findByRole('menuitem', {name:'导出场景'});
  expect(screen.queryByRole('menuitem', {name:'加载场景'})).toBeNull();
  expect(screen.queryByRole('menuitem', {name:'放弃修改…'})).toBeNull();
  fireEvent.click(save);
  expect(onExport).toHaveBeenCalledOnce();
});

test('an unsaved scene stays accessible for validation and requires confirmation to discard', async () => {
  const {show, onDiscard, onSelect, onCreate} = setup({dirty:true, scenes:[scenes[1]]});
  const panel = await show();
  for (const name of ['新建场景', '导入场景', 'other']) {
    const button = panel.getByRole('button', {name});
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
  }
  expect(onSelect).not.toHaveBeenCalled();
  expect(onCreate).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole('button', {name:'管理场景 demo-scene'}));
  expect(await screen.findByRole('menuitem', {name:'复制为新场景'})).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('menuitem', {name:'校验场景'})).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', {name:'加载场景'})).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', {name:'放弃修改…'}));
  const confirmation = await screen.findByRole('dialog', {name:'放弃场景修改？'});
  expect(confirmation).toHaveTextContent('demo-scene');
  expect(onDiscard).not.toHaveBeenCalled();
  fireEvent.click(within(confirmation).getByRole('button', {name:'放弃修改'}));
  expect(onDiscard).toHaveBeenCalledOnce();
});

test('the busy lock also guards the context menu route', async () => {
  const {show, onSelect} = setup({busy:true});
  const panel = await show();
  expect(panel.getByRole('button', {name:'刷新项目'})).toBeDisabled();
  expect(panel.getByRole('button', {name:'管理场景 demo-scene'})).toBeDisabled();
  const row = panel.getByRole('button', {name:'other'});
  fireEvent.click(row);
  fireEvent.contextMenu(row);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
});

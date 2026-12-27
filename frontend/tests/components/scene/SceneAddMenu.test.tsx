import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import type {Workspace} from '@/api';
import EditorContextMenu from '@/projects/EditorContextMenu';
import {sceneCreationEntries} from '@/scene/SceneAddMenu';

afterEach(cleanup);

const templates:Workspace['templates'] = [
  {key:'heavy-9', definition_id:'heavy', version:'1.0.9', programs:[]},
  {key:'red', definition_id:'heavy', version:'1.0.10', variant_id:'red', variant_name:'红方', programs:[]},
  {key:'blue', definition_id:'heavy', version:'1.0.10', variant_id:'blue', variant_name:'蓝方', programs:[]},
  {key:'sentry', definition_id:'infantry', version:'1.0', variant_name:'哨兵', programs:[]},
  {key:'old', definition_id:'infantry', version:'1.0', variant_name:'旧版本', programs:[], is_current:false},
];

test('a robot family leads to its versions and PROTOs, preserving the exact selected key', async () => {
  const edit = vi.fn(), close = vi.fn();
  render(<EditorContextMenu label="层级操作" position={{left:20, top:20}} onClose={close}
    entries={sceneCreationEntries(templates, edit)}/>);
  fireEvent.keyDown(screen.getByRole('menuitem', {name:'添加机器人'}), {key:'ArrowRight'});
  const families = within(await screen.findByRole('menu', {name:'添加机器人'}));
  expect(families.getAllByRole('menuitem')).toHaveLength(2);
  expect(families.getByRole('menuitem', {name:'infantry · 1.0 · 哨兵'})).not.toHaveAttribute('aria-haspopup');
  expect(families.queryByText('红方')).toBeNull();
  fireEvent.click(families.getByRole('menuitem', {name:'heavy'}));
  const versions = within(await screen.findByRole('menu', {name:'heavy'}));
  expect(versions.getAllByRole('menuitem').map(row=>row.textContent)).toEqual(['1.0.10', '1.0.9 · 基础 PROTO']);
  fireEvent.click(versions.getByRole('menuitem', {name:'1.0.10'}));
  const variants = within(await screen.findByRole('menu', {name:'1.0.10'}));
  fireEvent.click(variants.getByRole('menuitem', {name:'蓝方'}));
  expect(edit).toHaveBeenCalledExactlyOnceWith({type:'addRobot', key:'blue'});
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(edit.mock.invocationCallOrder[0]);
});

test('single-version models share a row with the version and disambiguate identical PROTO names', () => {
  const edit = vi.fn();
  const template = {definition_id:'heavy', version:'1.0.1', programs:[], variant_name:'机械臂'};
  const entries = sceneCreationEntries([
    {...template, key:'left@1', variant_id:'left'},
    {...template, key:'right@1', variant_id:'right'},
    {...template, key:'scout@1', definition_id:'scout', variant_id:'arm'},
    {...template, key:'scout@2', definition_id:'scout', variant_id:'arm2'},
  ], edit);
  const models = entries[0].children!;
  expect(models.map(entry => entry.label)).toEqual(['heavy · 1.0.1','scout · 1.0.1']);
  expect(new Set(models.map(entry=>entry.id)).size).toBe(2);
  const arms = models[0].children!;
  expect(arms.map(entry => entry.label)).toEqual(['机械臂 · left', '机械臂 · right']);
  arms[1].action!();
  expect(edit).toHaveBeenCalledExactlyOnceWith({type:'addRobot', key:'right@1'});
});

test('historical templates stay unavailable and primitives are still one-click actions', () => {
  const edit = vi.fn();
  const entries = sceneCreationEntries(templates.filter(template=>template.is_current===false), edit);
  expect(entries.map(item=>item.label)).toEqual(['添加箱体','添加球体','添加圆柱']);
  entries[0].action!();
  expect(edit).toHaveBeenCalledExactlyOnceWith({type:'addObject', geometry:{kind:'box', size_m:[1,1,1]}});
});

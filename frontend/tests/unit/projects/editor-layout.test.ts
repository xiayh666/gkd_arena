// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { Actions, DockLocation, Model, TabNode } from "flexlayout-react";
import { defaultLayout, loadLayout, openEditorTab, saveLayout } from "@/projects/editor-layout";
beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      clear: () => values.clear(),
    },
  });
});
afterEach(() => window.localStorage.clear());
// 移动标签和调整列权重后，恢复布局仍保留内容标识与尺寸。
test("dock and resize layout persists independently per scene", () => {
  const model = Model.fromJson(defaultLayout());
  model.doAction(
    Actions.moveNode("console", "right", DockLocation.CENTER, -1, true),
  );
  model.doAction(Actions.adjustWeights("root", [25, 50, 25]));
  saveLayout("one", model);
  const restored = loadLayout("one");
  expect(restored.getNodeById("console")?.getParent()?.getId()).toBe("right");
  expect(restored.toJson().layout.children!.map((node) => node.weight)).toEqual(
    [25, 50, 25],
  );
  expect(loadLayout("two").getNodeById("console")?.getParent()?.getId()).toBe(
    "center",
  );
});
test('a legacy on-demand layout can prepare the scene while the console is selected', () => {
  const model = Model.fromJson(defaultLayout());
  model.doAction(Actions.updateNodeAttributes('viewport', {enableRenderOnDemand:true}));
  model.doAction(Actions.selectTab('console'));
  saveLayout('console-first', model);
  const restored = loadLayout('console-first');
  const viewport = restored.getNodeById('viewport') as TabNode;
  expect(viewport.isSelected()).toBe(false);
  expect(viewport.isEnableRenderOnDemand()).toBe(false);
});

// 损坏的存储不能使编辑器丢失必需标签。
test("invalid saved layouts recover to the seven remaining tabs", () => {
  window.localStorage.setItem("arena.editor.layout.v1.broken", "{}");
  const model = loadLayout("broken");
  expect(model.getNodeById("viewport")).toBeInstanceOf(TabNode);
  expect(model.getNodeById("console")).toBeInstanceOf(TabNode);
});

// 旧布局去掉资源标签，将原底部控制台并入主区域，不丢弃用户调整过的列宽。
test('migrates obsolete assets panel without resetting column widths',()=>{
 const json=defaultLayout();json.layout.children![0].weight=25;json.layout.children![1].weight=50;json.layout.children![2].weight=25;
 const center=json.layout.children![1] as any;center.children=center.children.filter((n:any)=>n.id!=='console');
 json.layout.children![1]={type:'row',id:'middle',weight:50,children:[center,{type:'tabset',id:'bottom',children:[{type:'tab',id:'assets',component:'assets',name:'项目资源'},{type:'tab',id:'console',component:'console',name:'控制台'}]}]} as any;
 window.localStorage.setItem('arena.editor.layout.v1.legacy',JSON.stringify(json));
 const model=loadLayout('legacy');expect(model.getNodeById('assets')).toBeUndefined();expect(model.getNodeById('console')?.getParent()?.getId()).toBe('center');
 expect(model.toJson().layout.children![0].weight).toBe(25);
});
// 新增导航标签时保留用户列宽、已有停靠位置与选中标签。
test('adds navigation to an existing dock layout without resetting widths',()=>{
 const json=defaultLayout();const center=json.layout.children![1]as any;center.children=center.children.filter((node:any)=>node.id!=='navigation');json.layout.children![0].weight=27;
 window.localStorage.setItem('arena.editor.layout.v1.before-navigation',JSON.stringify(json));
 const model=loadLayout('before-navigation');expect(model.getNodeById('navigation')?.getParent()?.getId()).toBe('center');expect(model.toJson().layout.children![0].weight).toBe(27);
});

test('adds a visible remote beside inspector while preserving existing docks', () => {
  const json=defaultLayout();
  const right=json.layout.children![2] as any;
  right.children=right.children.filter((node:any)=>node.id!=='remote');
  json.layout.children![0].weight=26;
  window.localStorage.setItem('arena.editor.layout.v1.before-remote',JSON.stringify(json));
  const model=loadLayout('before-remote');
  expect(model.getNodeById('remote')?.getParent()?.getId()).toBe('right');
  expect((model.getNodeById('remote')?.getParent() as any).getSelectedNode()?.getId()).toBe('remote');
  expect(model.toJson().layout.children![0].weight).toBe(26);
});

test('moves scene selection out of saved docks without losing panel positions or widths', () => {
  const json = defaultLayout();
  const left = json.layout.children![0] as any;
  left.children.push({ type: 'tab', id: 'scenes', component: 'scenes', name: '场景' });
  const model = Model.fromJson(json);
  model.doAction(Actions.selectTab('scenes'));
  model.doAction(Actions.moveNode('console', 'right', DockLocation.CENTER, -1, true));
  model.doAction(Actions.adjustWeights('root', [27, 51, 22]));
  saveLayout('before-scene-selector', model);
  const restored = loadLayout('before-scene-selector');
  expect(restored.getNodeById('scenes')).toBeUndefined();
  expect(restored.getNodeById('hierarchy')?.getParent()?.getId()).toBe('left');
  expect(restored.getNodeById('console')?.getParent()?.getId()).toBe('right');
  expect(restored.toJson().layout.children!.map(node => node.weight)).toEqual([27, 51, 22]);
});

test('removes the obsolete runtime tab without discarding user tabs or column widths', () => {
  const model = Model.fromJson(defaultLayout());
  expect(model.getNodeById('runtime')).toBeUndefined();
  model.doAction(Actions.moveNode('console', 'right', DockLocation.CENTER, -1, true));
  model.doAction(Actions.addNode({type:'tab', id:'runtime', component:'runtime', name:'运行状态'}, 'center', DockLocation.CENTER, -1, true));
  model.doAction(Actions.deleteTab('navigation'));
  model.doAction(Actions.adjustWeights('root', [27, 51, 22]));
  saveLayout('with-runtime', model);
  const restored = loadLayout('with-runtime');
  expect(restored.getNodeById('runtime')).toBeUndefined();
  expect(restored.getNodeById('navigation')).toBeUndefined();
  expect(restored.getNodeById('console')?.getParent()?.getId()).toBe('right');
  expect(restored.toJson().layout.children!.map(node => node.weight)).toEqual([27, 51, 22]);
  openEditorTab(restored, 'navigation');
  expect(restored.getNodeById('navigation')).toBeInstanceOf(TabNode);
  openEditorTab(restored, 'runtime');
  expect(restored.getNodeById('runtime')).toBeUndefined();
});

test('teaching opens independently and older saved layouts keep closed operator tabs',()=>{
  const legacy=defaultLayout();
  legacy.layout.children![0].weight=24;
  window.localStorage.setItem('arena.editor.layout.v1.before-teaching',JSON.stringify(legacy));
  const model=loadLayout('before-teaching');
  expect(model.toJson().layout.children![0].weight).toBe(24);
  expect(model.getNodeById('teaching')).toBeUndefined();
  openEditorTab(model,'remote');
  openEditorTab(model,'teaching');
  expect((model.getNodeById('remote') as TabNode).isSelected()).toBe(true);
  expect(model.getNodeById('teaching')?.getParent()?.getId()).toBe('center');
  model.doAction(Actions.deleteTab('remote'));
  saveLayout('split',model);
  const restored=loadLayout('split');
  expect(restored.getNodeById('remote')).toBeUndefined();
  expect((restored.getNodeById('teaching') as TabNode).isSelected()).toBe(true);
  openEditorTab(restored,'remote');
  expect(restored.getNodeById('remote')?.getParent()?.getId()).toBe('right');
});

test('restoring an old teaching tab updates its title in place and keeps the saved layout', () => {
  const model = Model.fromJson(defaultLayout());
  openEditorTab(model, 'teaching');
  expect((model.getNodeById('teaching') as TabNode).getName()).toBe('示教执行');
  model.doAction(Actions.updateNodeAttributes('teaching', {name:'末端示教'}));
  model.doAction(Actions.moveNode('teaching', 'right', DockLocation.CENTER, 0, true));
  model.doAction(Actions.adjustWeights('root', [20, 45, 35]));
  model.doAction(Actions.deleteTab('remote'));
  saveLayout('teaching-layout', model);

  const restored = loadLayout('teaching-layout');
  const teaching = restored.getNodeById('teaching') as TabNode;
  expect(teaching.getName()).toBe('示教执行');
  expect(teaching.getParent()?.getId()).toBe('right');
  expect(teaching.isSelected()).toBe(true);
  expect(restored.getNodeById('remote')).toBeUndefined();
  expect(restored.toJson().layout.children!.map(node => node.weight)).toEqual([20, 45, 35]);
});

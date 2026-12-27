import {isDebugTool} from '../vehicle/tools';
import {teachingTitle} from '../teaching/labels';
import { Actions, DockLocation, TabNode, TabSetNode, Model, type IJsonModel } from "flexlayout-react";
export const editorTabs = {
  hierarchy: "层级",
  viewport: "场景视图",
  navigation: "导航视图",
  remote: "遥控器",
  teaching: teachingTitle,
  inspector: "属性",
  devices: "设备连接",
  console: "控制台",
};
const tab = (id: keyof typeof editorTabs) => ({
  type: "tab" as const,
  id,
  name: editorTabs[id],
  component: id,
});
export function defaultLayout(): IJsonModel {
  return {
    global: {
      tabEnableClose: false,
      tabSetEnableMaximize: false,
      tabEnableRename: false,
      tabEnablePopout: false,
      tabEnableFloat: false,
      tabEnableRenderOnDemand: false,
      tabSetMinWidth: 120,
      tabSetMinHeight: 90,
      enableEdgeDock: true,
    },
    borders: [],
    layout: {
      type: "row",
      id: "root",
      children: [
        {
          type: "tabset",
          id: "left",
          name: "场景导航标签页",
          weight: 20,
          children: [tab("hierarchy")],
        },
        {
          type: "tabset",
          id: "center",
          weight: 58,
          enableMaximize: true,
          name: "场景工作区标签页",
          children: [tab("viewport"), tab("navigation"), tab("console")],
        },
        {
          type: "tabset",
          id: "right",
          name: "属性面板标签页",
          weight: 22,
          children: [tab("inspector"), tab("remote"), tab("devices")],
        },
      ],
    },
  };
}
const key = (scene: string) => "arena.editor.layout.v1." + scene;
export function loadLayout(scene: string): Model {
  try {
    const raw = window.localStorage.getItem(key(scene));
    if (raw) {
      const json = JSON.parse(raw) as IJsonModel;
      const model = Model.fromJson(json);
      // The first frame is required even if a saved layout opens another tab.
      if (model.getNodeById("viewport")) {
        model.doAction(Actions.updateNodeAttributes("viewport", {enableRenderOnDemand:false}));
      }
      const closed = new Set((json as IJsonModel & {closed?:string[]}).closed ?? []);
      model.visitNodes(node=>{
        if (!(node instanceof TabNode)) return;
        const id = node.getId();
        if (isDebugTool(id)) {
          model.doAction(Actions.updateNodeAttributes(id, {enableClose:false}));
        } else if (Object.hasOwn(editorTabs, id)) {
          // Layouts persist dock positions. Built-in titles belong to the current UI.
          const name = editorTabs[id as keyof typeof editorTabs];
          if (node.getName() !== name) model.doAction(Actions.updateNodeAttributes(id, {name}));
        }
      });
      for (const id of ["scenes", "runtime"]) {
        if (model.getNodeById(id)) model.doAction(Actions.deleteTab(id));
      }
      const obsolete=model.getNodeById("assets");
      if(obsolete){
        const bottom=model.getNodeById("bottom");
        if(bottom instanceof TabSetNode && model.getNodeById("console")?.getParent()===bottom && bottom.getChildren().every(node=>["assets","console"].includes(node.getId())) && model.getNodeById("center")){
          model.doAction(Actions.moveNode("console","center",DockLocation.CENTER,-1,false));
        }
        model.doAction(Actions.deleteTab("assets"));
      }
      if(!closed.has("navigation")&&!model.getNodeById("navigation")&&model.getNodeById("viewport")?.getParent()){
        model.doAction(Actions.addNode(tab("navigation"),model.getNodeById("viewport")!.getParent()!.getId(),DockLocation.CENTER,-1,false));
      }
      if (!closed.has("remote")&&!model.getNodeById("remote")) {
        const target = model.getNodeById("inspector")?.getParent() || model.getNodeById("viewport")?.getParent();
        if (target) model.doAction(Actions.addNode(tab("remote"), target.getId(), DockLocation.CENTER, 0, true));
      }
      // Teaching opens on demand. A saved layout from before this panel
      // existed must retain the user's tab positions and widths.
      if (!model.getNodeById("teaching")) closed.add("teaching");
      const found: string[] = [];
      model.visitNodes((node) => {
        if (node.getType() === "tab" && !isDebugTool(node.getId())) found.push(node.getId());
      });
      if (
        found.includes("viewport") &&
        found.every(id=>Object.hasOwn(editorTabs,id)) &&
        Object.keys(editorTabs).every(id=>found.includes(id)||closed.has(id))
      ) {
        syncMaximize(model);
        return model;
      }
    }
  } catch {
    /* Unsupported/corrupt layouts fall back to a usable editor. */
  }
  return Model.fromJson(defaultLayout());
}
export function saveLayout(scene: string, model: Model) {
  try {
    const closed=Object.keys(editorTabs).filter(id=>!model.getNodeById(id));
    window.localStorage.setItem(key(scene), JSON.stringify({...model.toJson(),closed}));
  } catch {
    /* Layout persistence is optional when storage is unavailable. */
  }
}

export function syncMaximize(model: Model) {
  const changes: { id: string; enabled: boolean }[] = [];
  model.visitNodes((node) => {
    if (node instanceof TabSetNode) {
      const id=node.getSelectedNode()?.getId()||"";
      const enabled = ["viewport","remote","teaching"].includes(id)||isDebugTool(id);
      if (node.isEnableMaximize() !== enabled)
        changes.push({ id: node.getId(), enabled });
    }
  });
  for (const change of changes)
    model.doAction(
      Actions.updateNodeAttributes(change.id, {
        enableMaximize: change.enabled,
      }),
    );
}

export function openEditorTab(model:Model,name:string){
  if(!Object.hasOwn(editorTabs,name))return;
  const maximized=model.getMaximizedTabset();
  if(maximized&&model.getNodeById(name)?.getParent()!==maximized)
    model.doAction(Actions.maximizeToggle(maximized.getId()));
  if(!model.getNodeById(name)){
    const side=name==='hierarchy'?'left':['inspector','remote','devices'].includes(name)?'right':'center';
    const anchor=model.getNodeById(side)??model.getNodeById('viewport')?.getParent();
    if(!anchor)return;
    const direction=model.getNodeById(side)||side==='center'?DockLocation.CENTER:side==='left'?DockLocation.LEFT:DockLocation.RIGHT;
    model.doAction(Actions.addNode(tab(name as keyof typeof editorTabs),anchor.getId(),direction,-1,true));
  }else model.doAction(Actions.selectTab(name));
}

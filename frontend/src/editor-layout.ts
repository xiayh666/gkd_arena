import { Actions, DockLocation, TabSetNode, Model, type IJsonModel } from "flexlayout-react";
export const editorTabs = {
  hierarchy: "层级",
  viewport: "场景视图",
  navigation: "导航视图",
  runtime: "运行状态",
  remote: "遥控器",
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
          children: [tab("viewport"), tab("navigation"), tab("runtime"), tab("console")],
        },
        {
          type: "tabset",
          id: "right",
          name: "属性面板标签页",
          weight: 22,
          children: [tab("remote"), tab("inspector"), tab("devices")],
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
      if (model.getNodeById("scenes")) {
        model.doAction(Actions.deleteTab("scenes"));
      }
      const obsolete=model.getNodeById("assets");
      if(obsolete){
        const bottom=model.getNodeById("bottom");
        if(bottom instanceof TabSetNode && model.getNodeById("console")?.getParent()===bottom && bottom.getChildren().every(node=>["assets","console"].includes(node.getId())) && model.getNodeById("center")){
          model.doAction(Actions.moveNode("console","center",DockLocation.CENTER,-1,false));
        }
        model.doAction(Actions.deleteTab("assets"));
      }
      if(!model.getNodeById("navigation")&&model.getNodeById("viewport")?.getParent()){
        model.doAction(Actions.addNode(tab("navigation"),model.getNodeById("viewport")!.getParent()!.getId(),DockLocation.CENTER,-1,false));
      }
      if (!model.getNodeById("remote")) {
        const target = model.getNodeById("inspector")?.getParent() || model.getNodeById("viewport")?.getParent();
        if (target) model.doAction(Actions.addNode(tab("remote"), target.getId(), DockLocation.CENTER, 0, true));
      }
      const found: string[] = [];
      model.visitNodes((node) => {
        if (node.getType() === "tab") found.push(node.getId());
      });
      if (
        found.length === Object.keys(editorTabs).length &&
        Object.keys(editorTabs).every((id) => found.includes(id))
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
    window.localStorage.setItem(key(scene), JSON.stringify(model.toJson()));
  } catch {
    /* Layout persistence is optional when storage is unavailable. */
  }
}

export function syncMaximize(model: Model) {
  const changes: { id: string; enabled: boolean }[] = [];
  model.visitNodes((node) => {
    if (node instanceof TabSetNode) {
      const enabled = node.getSelectedNode()?.getId() === "viewport";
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

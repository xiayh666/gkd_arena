import {useCallback, useState, useSyncExternalStore} from 'react';
import {Actions, TabNode, type Model} from 'flexlayout-react';
import {PanelsTopLeft, X} from 'lucide-react';
import {offlineEditor} from '../simulation/engine';
import {menuPosition} from '../ui/menu-trigger';
import {PanelIcon} from '../ui/panel-icons';
import {debugTools, isDebugTool, openDebugTool} from '../vehicle/tools';
import EditorContextMenu, {EditorMenuButton, type EditorMenuEntry} from './EditorContextMenu';
import {editorTabs, openEditorTab} from './editor-layout';

const views = ['viewport', 'hierarchy', 'inspector', 'navigation', 'devices', 'console'] as const;
export const controls = ['remote', 'teaching'] as const;
export type Control = typeof controls[number];
const panels = [...views, ...controls, ...debugTools.map(tool => tool.id)];

// Membership changes on close, reopen and layout reset. Moving a tab, hiding
// it behind another tab or maximizing another group leaves it open.
function useOpenPanels(model: Model) {
  const subscribe = useCallback((notify: () => void) => {
    model.addChangeListener(notify);
    return () => model.removeChangeListener(notify);
  }, [model]);
  const ids = useSyncExternalStore(subscribe, () => panels.filter(id => model.getNodeById(id)).join(','));
  return new Set(ids.split(','));
}

type SceneViews = {
  supported: readonly Control[];
  openControl: (id: Control) => void;
  resetLayout: () => void;
};

export default function ViewMenu({layout, scene}: {layout: Model; scene?: SceneViews}) {
  const opened = useOpenPanels(layout);
  const entries: EditorMenuEntry[] = [];
  if (scene) {
    for (const id of views) entries.push({
      id, label:editorTabs[id], icon:<PanelIcon id={id}/>, panelOpen:opened.has(id),
      dividerBefore:id === 'navigation', action:() => openEditorTab(layout, id),
    });
    for (const [index, id] of controls.filter(id => scene.supported.includes(id) || opened.has(id)).entries()) {
      entries.push({id, label:editorTabs[id], icon:<PanelIcon id={id}/>, panelOpen:opened.has(id),
        dividerBefore:index === 0, action:() => scene.openControl(id)});
    }
  }
  for (const {id, label, channel} of debugTools) {
    if (offlineEditor && channel !== 'monitor') continue;
    entries.push({id, label, icon:<PanelIcon id={id}/>, panelOpen:opened.has(id),
      dividerBefore:id === 'debug-motors', action:() => openDebugTool(layout, id)});
  }
  if (scene) entries.push({id:'reset', label:'恢复默认布局', dividerBefore:true,
    icon:<PanelsTopLeft size={18}/>, action:scene.resetLayout});
  return <EditorMenuButton label="视图" entries={entries}/>;
}

export function useTabMenu(layout: Model) {
  const [tab, choose] = useState<{id: string; top: number; left: number} | null>(null);
  const close = () => {
    if (tab && layout.getNodeById(tab.id) instanceof TabNode) layout.doAction(Actions.deleteTab(tab.id));
  };
  const context = (node: unknown, event: React.MouseEvent<HTMLElement>) => {
    if (!(node instanceof TabNode)) return;
    const id = node.getId();
    if (!isDebugTool(id) && !Object.hasOwn(editorTabs, id)) return;
    event.preventDefault();
    event.stopPropagation();
    if (id !== 'viewport') choose({id, ...menuPosition(event)});
  };
  const menu = <EditorContextMenu position={tab} label="面板操作" onClose={() => choose(null)}
    entries={[{id:'close', label:'关闭', icon:<X size={18}/>, action:close}]}/>;
  return {context, menu};
}

import type {ITabRenderValues, TabNode} from 'flexlayout-react';
import {
  Activity, Box, Boxes, Cable, Cpu, FolderOpen, Gamepad2, ListTree, Move3d, Navigation, Puzzle,
  ScrollText, Settings2, SquareTerminal, Waypoints, Zap, type LucideIcon,
} from 'lucide-react';
import type {editorTabs} from '../projects/editor-layout';
import type {DebugTool} from '../vehicle/tools';

type Panel = keyof typeof editorTabs | DebugTool | 'model' | 'modules' | 'properties' | 'project-home';
const icons = {
  viewport: Boxes, hierarchy: ListTree, inspector: Settings2, navigation: Navigation, devices: Cpu, console: ScrollText,
  remote: Gamepad2, teaching: Move3d, model: Box, modules: Puzzle, properties: Settings2, 'project-home': FolderOpen,
  'debug-motors': Activity, 'debug-frames': Cable, 'debug-terminal': SquareTerminal, 'debug-actions': Zap,
  'debug-heavy': Waypoints,
} satisfies Record<Panel, LucideIcon>;

export function PanelIcon({id, size = 18}: {id: Panel; size?: number}) {
  const Icon = icons[id];
  return <Icon aria-hidden="true" focusable="false" size={size} strokeWidth={1.9}/>;
}

// Leave the tab text intact for accessibility, overflow menus and saved layouts.
export function renderPanelTab(node: TabNode, values: ITabRenderValues) {
  const id = node.getId();
  if (Object.hasOwn(icons, id)) values.leading = <PanelIcon id={id as Panel} size={16}/>;
}

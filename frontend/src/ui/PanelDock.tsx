import {useLayoutEffect, useRef} from 'react';
import {Actions, Layout, TabSetNode, type ILayoutProps, type Model} from 'flexlayout-react';
import 'flexlayout-react/style/light.css';
import {renderPanelTab} from './panel-icons';

// Resolve live paths after docking moves. Capture on the host so controls
// that intercept pointer events still activate their group.
function activateFocusedGroup(model: Model, target: Element) {
  const path = target.closest<HTMLElement>('[role="tabpanel"], .flexlayout__tabset')?.dataset.layoutPath;
  if (!path) return;
  const contains = (group: TabSetNode) => group.getPath() === path || group.getSelectedNode()?.getPath() === path;
  const current = model.getActiveTabset();
  if (current && contains(current)) return;
  let next: string | undefined;
  model.visitNodes(node => {
    if (node instanceof TabSetNode && contains(node)) next = node.getId();
  });
  if (next) model.doAction(Actions.setActiveTabset(next));
}

export default function PanelDock({label, ...layout}: ILayoutProps & {label: string}) {
  const root = useRef<HTMLDivElement>(null);
  const {model} = layout;
  useLayoutEffect(() => {
    // Listen on the DOM host so embedded controls count and portaled menus don't.
    const dock = root.current!;
    const activate = (event: FocusEvent | PointerEvent) => {
      if (event.target instanceof Element) activateFocusedGroup(model, event.target);
    };
    dock.addEventListener('focusin', activate, true);
    dock.addEventListener('pointerdown', activate, true);
    return () => {
      dock.removeEventListener('focusin', activate, true);
      dock.removeEventListener('pointerdown', activate, true);
    };
  }, [model]);
  return <div ref={root} className="editor-dock" aria-label={label}>
    <Layout realtimeResize onRenderTab={renderPanelTab} {...layout}/>
  </div>;
}

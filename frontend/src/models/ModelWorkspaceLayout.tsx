import type {ReactNode} from 'react';
import type {Model} from 'flexlayout-react';
import PanelDock from '../ui/PanelDock';

export default function ModelWorkspaceLayout({model, onModelChange, panels, label}: {
  model: Model; onModelChange: (model: Model) => void; panels: Record<string, ReactNode>; label: string;
}) {
  return <PanelDock label={label} model={model} onModelChange={onModelChange}
    factory={node => panels[node.getComponent() || '']}/>;
}

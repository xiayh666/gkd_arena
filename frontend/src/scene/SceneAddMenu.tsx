import {Bot, Box, Circle, Cylinder, Plus} from 'lucide-react';
import type {ObjectGeometry, Workspace} from '../api';
import {EditorMenuButton, type EditorMenuEntry} from '../projects/EditorContextMenu';

export function sceneCreationEntries(templates: Workspace['templates'], disabled: boolean,
  onRobot: (key: string) => void, onObject: (geometry: ObjectGeometry) => void): EditorMenuEntry[] {
  const robots = templates.filter(template => template.is_current !== false).map(template => {
    const variant = template.variant_name || (template.variant_id !== 'default' ? template.variant_id : '');
    return {
      id: template.key,
      label: [template.definition_id, template.version, variant].filter(Boolean).join(' · '),
      action: () => onRobot(template.key),
    };
  });
  const entries: EditorMenuEntry[] = [];
  if (robots.length) entries.push({
    id:'robots', label:'机器人', icon:<Bot size={17}/>, disabled, children:robots,
  });
  return [...entries,
    {id:'box', label:'箱体', icon:<Box size={17}/>, disabled, dividerBefore:!!entries.length,
      action:() => onObject({kind:'box', size_m:[1,1,1]})},
    {id:'sphere', label:'球体', icon:<Circle size={17}/>, disabled,
      action:() => onObject({kind:'sphere', radius_m:0.5})},
    {id:'cylinder', label:'圆柱', icon:<Cylinder size={17}/>, disabled,
      action:() => onObject({kind:'cylinder', radius_m:0.5, height_m:1})},
  ];
}

export default function SceneAddMenu({entries}: {entries: EditorMenuEntry[]}) {
  return <EditorMenuButton label="添加" icon={<Plus size={16}/>} entries={entries}/>;
}

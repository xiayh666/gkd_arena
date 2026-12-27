import {Bot, Box, Circle, Cylinder} from 'lucide-react';
import type {Workspace} from '../api';
import type {EditorMenuEntry} from '../projects/EditorContextMenu';
import type {SceneEdit} from './edits';

type Template = Workspace['templates'][number];
type Choose = (key:string) => void;
const collator = new Intl.Collator('zh-CN', {numeric:true});

function groupBy<Key>(templates:Template[], identify:(template:Template)=>Key) {
  const groups = new Map<Key,Template[]>();
  for (const template of templates) {
    const key = identify(template);
    const group = groups.get(key);
    if (group) group.push(template);
    else groups.set(key, [template]);
  }
  return groups;
}

function protoName(template:Template) {
  return template.variant_name?.trim() || (template.variant_id !== 'default' && template.variant_id) || '基础 PROTO';
}

// Names are editable. Expose the stable identifier only when the name is ambiguous.
export function protoEntries(templates:Template[], choose:Choose):EditorMenuEntry[] {
  const names = groupBy(templates, protoName);
  return templates.map(template => {
    const name = protoName(template);
    const matches = names.get(name)!;
    const uniqueId = template.variant_id && matches.filter(t => t.variant_id === template.variant_id).length === 1;
    const label = matches.length === 1 ? name : name + ' · ' + (uniqueId ? template.variant_id : template.key);
    return {id:template.key, label, action:() => choose(template.key)};
  });
}

// A single choice can share its parent's row. Always keep the innermost
// template key on a leaf so that addRobot pins the exact chosen revision.
function branch(id:string, label:string, children:EditorMenuEntry[]):EditorMenuEntry {
  if (children.length > 1) return {id, label, children};
  const only = children[0];
  return {...only, label:label + ' · ' + only.label};
}

function robotEntries(templates:Template[], choose:Choose) {
  const available = templates.filter(template => template.is_current !== false);
  return Array.from(groupBy(available, t => t.definition_id), ([model, family]) => {
    const versions = [...groupBy(family, t => t.version)];
    versions.sort(([a], [b]) => collator.compare(b ?? '', a ?? ''));
    const choices = versions.map(([version, variants]) => {
      const entries = protoEntries(variants, choose);
      return branch('version:' + (version ?? ''), version || '未标注版本', entries);
    });
    const entry = branch('model:' + model, model, choices);
    // Single-version families with multiple PROTOs still have a model-level
    // submenu. Their branch IDs must remain distinct across sibling models.
    return entry.children ? {...entry, id:'model:' + model} : entry;
  });
}

export function sceneCreationEntries(templates:Template[], edit:(action:SceneEdit)=>void):EditorMenuEntry[] {
  const robots = robotEntries(templates, key => edit({type:'addRobot', key}));
  const entries:EditorMenuEntry[] = [];
  if (robots.length) entries.push({
    id:'robots', label:'添加机器人', icon:<Bot size={17}/>, children:robots,
  });
  return [...entries,
    {id:'box', label:'添加箱体', icon:<Box size={17}/>, dividerBefore:!!entries.length,
      action:() => edit({type:'addObject', geometry:{kind:'box', size_m:[1,1,1]}})},
    {id:'sphere', label:'添加球体', icon:<Circle size={17}/>,
      action:() => edit({type:'addObject', geometry:{kind:'sphere', radius_m:0.5}})},
    {id:'cylinder', label:'添加圆柱', icon:<Cylinder size={17}/>,
      action:() => edit({type:'addObject', geometry:{kind:'cylinder', radius_m:0.5, height_m:1}})},
  ];
}

import {
  Activity, Bot, Cable, ChevronDown, ChevronRight, ClipboardPaste, Copy, CopyPlus, Cpu,
  Pencil, Redo2, RotateCcw, Scissors, Trash2, Undo2,
} from 'lucide-react';
import {objectMenu} from '../scene/ObjectTools';
import {protoEntries, sceneCreationEntries} from '../scene/SceneAddMenu';
import {motorsAtMesh, type OpenTool, type SceneEntity} from '../scene/scene-objects';
import type {SceneEdit} from '../scene/edits';
import type {Workspace} from '../api';
import type {EditorMenuEntry} from './EditorContextMenu';
import type {DebugTools} from '../vehicle/useDebugTools';

interface Context {
  target: SceneEntity | null;
  mesh?: string;
  templates: Workspace['templates'];
  open: OpenTool;
  edit: (action: SceneEdit) => void;
  rename: () => void;
  inspectMotor: (name: string) => void;
  debug: DebugTools['open'];
  editable: boolean;
  canPaste: boolean;
  undo?: () => void;
  redo?: () => void;
  expanded: boolean;
  toggle: () => void;
}

// A blank area acts on the collection. A row or mesh always acts on its own entity.
export function hierarchyEntries(context: Context): EditorMenuEntry[] {
  const {target, mesh, templates, open, edit, rename, inspectMotor, debug,
    editable, canPaste, undo, redo, expanded, toggle} = context;
  const expand: EditorMenuEntry = {
    id:'expand', label:expanded ? '折叠层级' : '展开层级', action:toggle,
    icon:expanded ? <ChevronRight size={17}/> : <ChevronDown size={17}/>, dividerBefore:true,
  };
  const paste: EditorMenuEntry = {id:'paste', label:'粘贴', shortcut:'Ctrl+V', icon:<ClipboardPaste size={17}/>,
    action:() => edit({type:'paste'})};
  if (!target || target.kind === 'scene') {
    const items: EditorMenuEntry[] = [];
    if (editable) {
      items.push(...sceneCreationEntries(templates, edit));
      if (canPaste) items.push({...paste, dividerBefore:true});
      if (undo) items.push({id:'undo', label:'撤销', shortcut:'Ctrl+Z', icon:<Undo2 size={17}/>, dividerBefore:!canPaste, action:undo});
      if (redo) items.push({id:'redo', label:'重做', shortcut:'Ctrl+Shift+Z', icon:<Redo2 size={17}/>, dividerBefore:!canPaste && !undo, action:redo});
    }
    if (target) {
      const [first, ...rest] = objectMenu(target, open);
      items.push({...first, dividerBefore:true}, ...rest);
    }
    return [...items, expand];
  }
  const items = objectMenu(target, open);
  if (target.kind === 'world') return items;
  const id = target.id;
  if (target.kind === 'robot') {
    const motors = motorsAtMesh(target, mesh);
    for (const name of motors) {
      items.push({id:'motor-' + name, label:'查看电机 ' + name, icon:<Cpu size={17}/>, action:() => inspectMotor(name)});
    }
    if (target.definition && (target.runtime?.environment_running || motors.length)) {
      items.push({id:'monitor', label:'监测此实例', icon:<Activity size={17}/>, children:[
        {id:'motor', label:'电机监测', icon:<Activity size={17}/>, action:() => debug('debug-motors', target, motors[0])},
        {id:'can', label:'CAN 监视', icon:<Cable size={17}/>, action:() => debug('debug-frames', target)},
      ]});
    }
    const {template, instance} = target;
    const alternatives = template && templates.filter(t => t.is_current !== false && t.key !== instance.template
      && t.definition_id === template.definition_id && t.version === template.version);
    if (editable && alternatives?.length) {
      items.push({id:'variant', label:'切换 PROTO', icon:<Bot size={17}/>,
        children:protoEntries(alternatives, key => edit({type:'variant', id, key}))});
    }
  }
  const copy: EditorMenuEntry = {id:'copy', label:'复制', shortcut:'Ctrl+C', icon:<Copy size={17}/>, action:() => edit({type:'copy', id})};
  if (!editable) return [...items, {...copy, dividerBefore:true}];
  items.push(
    {id:'transform', label:'重置变换', icon:<RotateCcw size={17}/>, children:[
      {id:'position', label:'重置位置', action:() => edit({type:'reset', id, part:'position'})},
      {id:'rotation', label:'重置旋转', action:() => edit({type:'reset', id, part:'rotation'})},
      {id:'scale', label:'重置缩放', action:() => edit({type:'reset', id, part:'scale'})},
      {id:'all', label:'全部重置', dividerBefore:true, action:() => edit({type:'reset', id, part:'all'})},
    ]},
    {id:'rename', label:'重命名', shortcut:'F2', icon:<Pencil size={17}/>, dividerBefore:true, action:rename},
    {id:'duplicate', label:'创建副本', shortcut:'Ctrl+D', icon:<CopyPlus size={17}/>, action:() => edit({type:'duplicate', id})},
    {id:'cut', label:'剪切', shortcut:'Ctrl+X', icon:<Scissors size={17}/>, action:() => edit({type:'cut', id})},
    copy,
  );
  if (canPaste) items.push(paste);
  items.push({id:'delete', label:'删除', shortcut:'Delete', icon:<Trash2 size={17}/>, danger:true, dividerBefore:true,
    action:() => edit({type:'remove', id})});
  return items;
}

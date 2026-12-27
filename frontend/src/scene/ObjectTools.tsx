import {realTeachingTitle} from '../teaching/labels';
import {useId, useState, type ReactNode} from 'react';
import {Box, Button, ListItemIcon, ListItemText, Menu, MenuItem, Stack, Typography} from '@mui/material';
import {operatorControls} from '../robots/robot-definition';
import {ExternalLink, Bot, Box as Cube, ChevronDown, Crosshair, Globe, Layers, Settings2} from 'lucide-react';
import {capability, targetsFor, type ObjectGraph, type ObjectPanel, type OpenTool, type SceneEntity} from './scene-objects';
import type {EditorMenuEntry} from '../projects/EditorContextMenu';

const entityIcons = {robot:Bot, object:Cube, scene:Layers, world:Globe};
export function ObjectIcon({target}:{target:SceneEntity}) {
  const Icon = entityIcons[target.kind];
  return <Icon size={18}/>;
}

export function objectMenu(target:SceneEntity, open:OpenTool):EditorMenuEntry[] {
  const tools: EditorMenuEntry[] = [
    {id:'focus', label:'聚焦', shortcut:'F', icon:<Crosshair size={17}/>, action:() => open(target,'locate')},
    {id:'inspector', label:'属性', icon:<Settings2 size={17}/>, action:() => open(target,'inspector')},
  ];
  if (target.kind==='robot' && target.definition && capability('teaching').supports(target) &&
      operatorControls(target.definition).realTeaching && ['localhost','127.0.0.1','[::1]'].includes(window.location.hostname)) {
    tools.push({id:'bench',label:realTeachingTitle,dividerBefore:true,icon:<ExternalLink size={17}/>,
      action:()=>{window.open('http://127.0.0.1:17902','_blank','noopener,noreferrer');}});
  }
  return tools;
}

export type ObjectContext = {graph:ObjectGraph; target:SceneEntity; open:OpenTool};
type PanelProps = ObjectContext & {panel:ObjectPanel};

// A panel owns its local controls, never its own copy of the scene selection.
function ObjectHeader({panel, graph, target, open}:PanelProps) {
  const [anchor,setAnchor] = useState<HTMLElement|null>(null);
  const id=useId();
  const supported = capability(panel).supports(target);
  const choices = targetsFor(graph, panel);
  const title = capability(panel).label;
  const name = supported ? target.label : choices.length ? '选择对象' : ({
    remote:'无可用接收器', teaching:'无可示教机械臂', devices:'无可用设备',
    navigation:'无导航机器人', inspector:'无可用对象',
  })[panel];
  return <Stack direction="row" spacing={.5} sx={{alignItems:"center",minHeight:46, px:1, py:.5, borderBottom:1, borderColor:'divider', flexShrink:0}}>
    <Button color="inherit" size="small" disabled={!choices.length} startIcon={supported?<ObjectIcon target={target}/>:<Bot size={18}/>}
      endIcon={<ChevronDown size={15}/>} aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor?id:undefined}
      aria-label={title+'对象 '+name} onClick={e => setAnchor(e.currentTarget)}
      sx={{minWidth:0, maxWidth:'100%', justifyContent:'flex-start', textTransform:'none', flex:'0 1 auto'}}>
      <Typography noWrap component="span" variant="subtitle2" title={name}>{name}</Typography>
    </Button>
    <Menu id={id} anchorEl={anchor} open={!!anchor} onClose={()=>setAnchor(null)} slotProps={{list:{'aria-label':title+'对象'}}}>
      {choices.map(e=><MenuItem key={e.key} selected={e.key===target.key} onClick={()=>{setAnchor(null);open(e,panel);}}>
        <ListItemIcon><ObjectIcon target={e}/></ListItemIcon><ListItemText primary={e.label} secondary={e.kind==='robot'?e.template?.definition_id:undefined}/>
      </MenuItem>)}
    </Menu>
  </Stack>;
}

export function ObjectPanelFrame({children,graph,target,open,panel}:PanelProps & {children:ReactNode}) {
  const tool = capability(panel);
  return <Stack role="region" aria-label={tool.label+'面板'} sx={{height:'100%',minHeight:0}}>
    <ObjectHeader panel={panel} graph={graph} target={target} open={open}/>
    {tool.supports(target) &&
      <Box className="object-panel-body" sx={{flex:1,minHeight:0,overflow:'auto'}}>{children}</Box>}
  </Stack>;
}

import {Fragment,useRef,useState, type ReactNode} from 'react';
import {materialMenuPaper,materialMenuList} from '../ui/material-menu';
import {Check,ChevronRight} from 'lucide-react';
import {Divider, ListItemIcon, ListItemText, Menu, MenuItem, Typography, type PopoverActions, Popper, Paper, MenuList, Fade, useTheme} from '@mui/material';

export interface EditorMenuEntry {
  id:string;
  label:string;
  icon?:ReactNode;
  disabled?:boolean;
  shortcut?:string;
  checked?:boolean;
  danger?:boolean;
  dividerBefore?:boolean;
  children?:EditorMenuEntry[];
  action?:()=>void;
}
type Branch={entries:EditorMenuEntry[];anchor:HTMLElement;keyboard:boolean};
/** Cascading desktop menus. Every submenu is bounded by the viewport by MUI. */
export default function EditorContextMenu({position,entries,onClose,label}:{position:{left:number;top:number}|null;entries:EditorMenuEntry[];onClose:()=>void;label:string}) {
  const theme=useTheme();
  const [branches,setBranches]=useState<Branch[]>([]);
  const rootPosition=useRef<PopoverActions|null>(null);
  const positions=useRef<({update:()=>unknown}|null)[]>([]);
  const reposition=()=>{rootPosition.current?.updatePosition();positions.current.forEach(popover=>{void popover?.update();});};
  const close=()=>{setBranches([]);onClose();};
  function open(entry:EditorMenuEntry,anchor:HTMLElement,depth:number,keyboard=false){
    if(entry.disabled)return;
    setBranches(previous=>[...previous.slice(0,depth),...(entry.children?[{entries:entry.children,anchor,keyboard}]:[])]);
  }
  const paperStyle={...materialMenuPaper,minWidth:280,maxWidth:360,maxHeight:'calc(100dvh - 32px)',overflowY:'auto' as const};
  const listStyle={...materialMenuList,paddingBlock:'8px','& .MuiDivider-root':{marginBlock:'8px'}};
  function items(list:EditorMenuEntry[],depth:number){return list.map(entry=><Fragment key={entry.id}>{entry.dividerBefore&&<Divider component="li"/>}<MenuItem aria-label={entry.label} disabled={entry.disabled}
    aria-haspopup={entry.children?'menu':undefined} aria-expanded={entry.children?branches[depth]?.entries===entry.children:undefined}
    selected={!!entry.checked||!!entry.children&&branches[depth]?.entries===entry.children}
    sx={{'& .MuiListItemIcon-root svg':{width:24,height:24},...(entry.danger?{color:'error.main'}:entry.checked?{color:'primary.main'}:{})}}
    onMouseEnter={event=>open(entry,event.currentTarget,depth)}
    onKeyDown={event=>{if(event.key==='ArrowRight'&&entry.children){event.preventDefault();event.stopPropagation();open(entry,event.currentTarget,depth,true);}}}
    onClick={event=>{if(entry.children)open(entry,event.currentTarget,depth,true);else{close();entry.action?.();}}}>
    <ListItemIcon sx={{color:'inherit'}}>{entry.checked?<Check size={16}/>:entry.icon}</ListItemIcon><ListItemText>{entry.label}</ListItemText>
    {entry.shortcut&&<Typography component="span" variant="body2" sx={{ml:2,color:'text.secondary',whiteSpace:'nowrap'}}>{entry.shortcut}</Typography>}
    {entry.children&&<ChevronRight size={20} style={{marginLeft:12,flexShrink:0}}/>}
  </MenuItem></Fragment>);}
  return <>
    <Menu disableEnforceFocus={branches.length>0} action={rootPosition} disableRestoreFocus open={!!position} anchorReference="anchorPosition" anchorPosition={position||undefined} onClose={close}
      slotProps={{transition:{onEntered:reposition},list:{'aria-label':label,sx:listStyle},paper:{sx:paperStyle}}}>
      {items(entries,0)}
      {!entries.length&&<><Divider/><Typography sx={{px:2,py:1}}>暂无操作</Typography></>}
    </Menu>
    {position&&branches.map((branch,index)=><Popper key={index} open anchorEl={branch.anchor} placement="right-start"
      popperRef={instance=>{positions.current[index]=instance;}} sx={{zIndex:theme=>theme.zIndex.modal+index+1}}
      modifiers={[{name:'offset',options:{offset:[-4,4]}},{name:'flip',options:{fallbackPlacements:['left-start','right-end','left-end']}},{name:'preventOverflow',options:{padding:8}}]}>
      <Fade in timeout={theme.transitions.duration.shorter}><Paper elevation={3} sx={paperStyle}>
        <MenuList sx={listStyle} autoFocusItem={branch.keyboard} aria-label={`${label} 子菜单 ${index+1}`} onKeyDown={event=>{
          if(event.key==='ArrowLeft'||event.key==='Escape'){
            event.preventDefault();event.stopPropagation();setBranches(previous=>previous.slice(0,index));branch.anchor.focus();
          }else if(event.key==='Tab'){event.preventDefault();close();branch.anchor.focus();}
        }}>
          {items(branch.entries,index+1)}
        </MenuList>
      </Paper></Fade>
    </Popper>)}
  </>;
}

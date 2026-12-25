import {Fragment,useEffect,useRef,useState,type ReactNode,type MouseEvent} from 'react';
import {Box,Typography} from '@mui/material';
import {ChevronRight,Folder} from 'lucide-react';
export interface ModuleTreeItem {id:string;label:string;ariaLabel:string;icon:ReactNode;detail?:string;editor?:ReactNode}
export interface ModuleTreeGroup {id:string;label:string;items:ModuleTreeItem[]}
export default function ModuleTree({groups,selected,onSelect,onContextMenu,onDoubleClick,extra,flat=false}:{groups:ModuleTreeGroup[];selected:string|null;onSelect:(id:string)=>void;onContextMenu?:(event:MouseEvent,id:string)=>void;onDoubleClick?:(id:string)=>void;extra?:ReactNode;flat?:boolean}){
 const [collapsed,setCollapsed]=useState<Set<string>>(()=>new Set()),[focused,setFocused]=useState<string|null>(null);
 const rows=useRef(new Map<string,HTMLElement>());
 const selectedGroup=groups.find(g=>g.items.some(i=>i.id===selected))?.id;
 useEffect(()=>{
  if(selectedGroup)setCollapsed(current=>{if(!current.has(selectedGroup))return current;const next=new Set(current);next.delete(selectedGroup);return next;});
 },[selected,selectedGroup]);
 const visible=groups.flatMap(g=>flat?g.items.map(i=>i.id):[g.id,...(collapsed.has(g.id)?[]:g.items.map(i=>i.id))]);
 const focus=(id:string)=>{setFocused(id);rows.current.get(id)?.focus();};
 const toggle=(id:string)=>setCollapsed(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;});
 const rowStyle={minHeight:32,display:'flex',alignItems:'center',gap:1,px:1,borderRadius:'4px',cursor:'default',outline:'none','&:hover':{bgcolor:'action.hover'},'&:focus-visible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:-2}};
 const renderItems=(group:ModuleTreeGroup)=>group.items.map(item=><Box component="li" role="treeitem" aria-label={item.ariaLabel} aria-selected={selected===item.id} data-program-id={item.id.startsWith('program:')?item.id.slice(8):undefined} key={item.id}
     ref={(element:HTMLElement|null)=>{if(element)rows.current.set(item.id,element);else rows.current.delete(item.id);}} tabIndex={item.editor?-1:(focused||selected||visible[0])===item.id?0:-1} onFocus={()=>setFocused(item.id)}
     onClick={()=>{if(!item.editor)onSelect(item.id);}} onDoubleClick={()=>onDoubleClick?.(item.id)} onContextMenu={event=>onContextMenu?.(event,item.id)}
     onKeyDown={event=>{
      if(item.editor)return;
      const index=visible.indexOf(item.id);
      if(event.key==='ArrowDown'){event.preventDefault();focus(visible[Math.min(index+1,visible.length-1)]);}
      if(event.key==='ArrowUp'){event.preventDefault();focus(visible[Math.max(index-1,0)]);}
      if(event.key==='ArrowLeft'&&!flat){event.preventDefault();focus(group.id);}
      if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item.id);}
      if(event.key==='Home'){event.preventDefault();focus(visible[0]);}
      if(event.key==='End'){event.preventDefault();focus(visible[visible.length-1]);}
     }} sx={{...rowStyle,minHeight:item.editor?64:32,bgcolor:selected===item.id?'action.selected':undefined,color:selected===item.id?'primary.main':'text.primary'}}>
     {item.editor||<>{item.icon}<Typography variant="body2" noWrap sx={{flex:1,minWidth:0}}>{item.label}</Typography>{item.detail&&<Typography variant="caption" color="text.secondary" noWrap sx={{maxWidth:'40%'}}>{item.detail}</Typography>}</>}
    </Box>);
 return <Box component="ul" role="tree" aria-label="模块目录" sx={{m:0,p:0,listStyle:'none'}}>
  {groups.map(group=>flat?<Fragment key={group.id}>{renderItems(group)}</Fragment>:<Box component="li" key={group.id} role="treeitem" aria-label={group.label} aria-expanded={!collapsed.has(group.id)} sx={{listStyle:'none'}}>
   <Box ref={(element:HTMLElement|null)=>{if(element)rows.current.set(group.id,element);else rows.current.delete(group.id);}} tabIndex={(focused||selected||visible[0])===group.id?0:-1} onFocus={()=>setFocused(group.id)} onClick={()=>toggle(group.id)} sx={rowStyle} onKeyDown={event=>{
    const index=visible.indexOf(group.id);
    if(event.key==='ArrowDown'){event.preventDefault();focus(visible[Math.min(index+1,visible.length-1)]);}
    if(event.key==='ArrowUp'){event.preventDefault();focus(visible[Math.max(index-1,0)]);}
    if(event.key==='ArrowRight'){event.preventDefault();if(collapsed.has(group.id))toggle(group.id);else if(group.items[0])focus(group.items[0].id);}
    if(event.key==='ArrowLeft'){event.preventDefault();if(!collapsed.has(group.id))toggle(group.id);}
    if(event.key==='Enter'||event.key===' '){event.preventDefault();toggle(group.id);}
    if(event.key==='Home'){event.preventDefault();focus(visible[0]);}
    if(event.key==='End'){event.preventDefault();focus(visible[visible.length-1]);}
   }}>
    <ChevronRight size={16} style={{transform:collapsed.has(group.id)?undefined:'rotate(90deg)',transition:'transform 150ms cubic-bezier(.2,0,0,1)'}}/>
    <Folder size={16}/><Typography variant="body2" sx={{flex:1,fontWeight:600}}>{group.label}</Typography><Typography variant="caption" color="text.secondary">{group.items.length}</Typography>
   </Box>
   {!collapsed.has(group.id)&&<Box component="ul" role="group" sx={{m:0,ml:2,p:0,pl:1,borderLeft:'1px solid',borderColor:'divider',listStyle:'none'}}>
    {renderItems(group)}
   </Box>}
  </Box>)}
  {extra&&<Box component="li" role="treeitem" aria-label="新程序" sx={{px:flat?1:2,py:1}}>{extra}</Box>}
 </Box>;
}

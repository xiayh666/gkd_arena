import {useEffect, useLayoutEffect, useRef, type MouseEvent, type ReactNode} from 'react';
import {
  Box, Divider, IconButton, InputAdornment, List, ListItem, ListItemButton, ListItemText,
  Menu, MenuList, Popover, TextField, Typography,
} from '@mui/material';
import {Check, MoreHorizontal, Plus, Search} from 'lucide-react';
import {materialMenuList, materialMenuPaper} from './material-menu';
import {backOnKey, focusMenuPage, MenuBack, menuPageStyle, useCompactMenu} from './MenuPage';

interface Entry {
  key: string;
  label: string;
  disabled?: boolean;
  manageDisabled?: boolean;
  editor?: ReactNode;
}

interface Action {
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}

interface Props {
  id: string;
  open: boolean;
  anchor: HTMLElement | null;
  onClose: () => void;
  title: string;
  headerAction?: ReactNode;
  labels: {dialog: string; search: string; list: string; empty: string; manage: string};
  search: string;
  onSearch: (text: string) => void;
  entries: Entry[];
  currentKey?: string;
  icon: ReactNode;
  onSelect: (key: string) => void;
  onManage: (event: MouseEvent, key: string) => void;
  menu: {
    label: string;
    title: string;
    position?: {top: number; left: number} | null;
    items: ReactNode;
    onClose: () => void;
    onExited?: () => void;
  };
  children?: ReactNode;
  actions: Action[];
}

const rowStyle = {borderRadius:'8px', py:.25, pl:1, pr:6, gap:1, minHeight:38};

function RowContent({icon, label, selected}: {icon: ReactNode; label: string; selected?: boolean}) {
  return <>
    <Box sx={{width:24, display:'grid', placeItems:'center', color:selected ? 'primary.main' : 'text.secondary'}}>
      {selected ? <Check size={20}/> : icon}
    </Box>
    <ListItemText primary={label} slotProps={{primary:{variant:'body2', noWrap:true, title:label, sx:{fontWeight:selected ? 600 : 400}}}}/>
  </>;
}

// The owner decides whether choosing a row closes the panel. Opening a row's
// menu is a separate action so it need not change the selection.
export default function SelectionPanel({
  id, open, anchor, onClose, title, headerAction, labels, search, onSearch, entries,
  currentKey, icon, onSelect, onManage, menu, children, actions,
}: Props) {
  const compact = useCompactMenu();
  const inline = compact && open && !!menu.position;
  const page = useRef<HTMLUListElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const previous = useRef<{key: string; scrollTop: number}>();
  const wasInline = useRef(false);
  useLayoutEffect(() => {
    if (wasInline.current === inline) return;
    wasInline.current = inline;
    if (inline && page.current) focusMenuPage(page.current);
    if (!inline && open && !menu.position) {
      if (list.current && previous.current) {
        const {key, scrollTop} = previous.current;
        list.current.scrollTop = scrollTop;
        const buttons = Array.from(list.current.querySelectorAll<HTMLButtonElement>('[data-manage-key]:enabled'));
        (buttons.find(button => button.dataset.manageKey === key) ?? buttons[0])?.focus();
      }
      // Inline pages have no exit transition. Start any pending row editor
      // once its parent has been restored, just as after a desktop menu exits.
      menu.onExited?.();
    }
  }, [inline, open, menu]);
  const searchable = entries.length > 6;
  const query = searchable ? search.trim().toLocaleLowerCase() : '';
  const visible = entries.filter(item => item.label.toLocaleLowerCase().includes(query));
  useEffect(() => {
    if ((!open || !searchable) && search) onSearch('');
  }, [open, searchable, search, onSearch]);

  const rect = compact && open && anchor?.getBoundingClientRect();
  const style = rect ? menuPageStyle({left:rect.left, top:rect.bottom + 4}, 316) : undefined;
  const close = () => {
    if (menu.position) menu.onClose();
    onClose();
  };
  return <>
  <Popover open={open} anchorEl={anchor} anchorReference={style ? 'none' : 'anchorEl'}
    onClose={(_, reason) => {
      if (inline && reason === 'escapeKeyDown') menu.onClose();
      else close();
    }}
    anchorOrigin={{vertical:'bottom', horizontal:'left'}} transformOrigin={{vertical:'top', horizontal:'left'}}
    slotProps={{paper:{id, role:'dialog', 'aria-label':labels.dialog, style, sx:{
      ...materialMenuPaper, mt:style ? 0 : .5, width:316, display:'flex', flexDirection:'column', overflow:'hidden',
    }}}}>
    {inline ? <MenuList ref={page} aria-label={menu.label}
      sx={{...materialMenuList, minHeight:0, overflowY:'auto', scrollPaddingTop:52}}
      onKeyDown={event => {
        if (event.key === 'Tab') { event.preventDefault(); close(); }
        else backOnKey(event, menu.onClose);
      }}>
      <MenuBack title={menu.title} onBack={menu.onClose}/>
      {menu.items}
    </MenuList> : <>
    <Box sx={{px:1.75, py:1.25, display:'flex', alignItems:'center', gap:1, flexShrink:0}}>
      <Typography variant="subtitle2" sx={{flex:1}}>{title}</Typography>
      {headerAction}
    </Box>
    {searchable && <Box sx={{px:1, pb:1, flexShrink:0}}>
      <TextField fullWidth size="small" label={labels.search} value={search} onChange={event => onSearch(event.target.value)}
        slotProps={{input:{startAdornment:<InputAdornment position="start"><Search size={18}/></InputAdornment>}}}/>
    </Box>}
    <List ref={list} aria-label={labels.list} sx={{pt:0, px:.75, pb:.5, minHeight:0, maxHeight:280, overflowY:'auto'}}>
      {visible.map(({key, label, disabled, manageDisabled, editor}) => {
        const selected = key === currentKey;
        const manage = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (manageDisabled) return;
          previous.current = {key, scrollTop:list.current?.scrollTop ?? 0};
          onManage(event, key);
        };
        return <ListItem key={key} disablePadding onContextMenu={editor ? undefined : manage}
          sx={{borderRadius:'8px', mb:.5, overflow:'hidden'}}
          secondaryAction={editor ? undefined :
            <IconButton size="small" data-manage-key={key} aria-haspopup="menu" aria-label={labels.manage + ' ' + label}
              onClick={manage} disabled={manageDisabled}><MoreHorizontal size={18}/></IconButton>}>
          {editor ? <Box sx={{p:1, width:'100%'}}>{editor}</Box> :
            <ListItemButton selected={selected} aria-current={selected || undefined} disabled={disabled}
              onClick={disabled ? undefined : () => onSelect(key)} sx={rowStyle}>
              <RowContent icon={icon} label={label} selected={selected}/>
            </ListItemButton>}
        </ListItem>;
      })}
      {!visible.length && <Typography variant="body2" color="text.secondary" sx={{p:2}}>{labels.empty}</Typography>}
    </List>
    {children && <><Divider/><Box sx={{p:1.5}}>{children}</Box></>}
    <Box component="footer" sx={{p:1, borderTop:1, borderColor:'divider', flexShrink:0}}>
      {actions.map(action => <ListItemButton key={action.label} aria-haspopup="dialog" disabled={action.disabled}
        onClick={action.disabled ? undefined : action.onClick} sx={rowStyle}>
        <RowContent label={action.label} icon={action.icon ?? <Plus size={20}/>}/>
      </ListItemButton>)}
    </Box>
    </>}
  </Popover>
  {!inline && <Menu open={!!menu.position} onClose={menu.onClose} disableRestoreFocus={!!menu.onExited}
    anchorReference="anchorPosition" anchorPosition={menu.position ?? undefined}
    slotProps={{list:{'aria-label':menu.label}, transition:{onExited:menu.onExited}}}>
    {menu.items}
  </Menu>}
  </>;
}

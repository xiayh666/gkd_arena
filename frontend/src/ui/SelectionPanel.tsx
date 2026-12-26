import {useEffect, type MouseEvent, type ReactNode} from 'react';
import {
  Box, Divider, IconButton, InputAdornment, List, ListItem, ListItemButton, ListItemText,
  Popover, TextField, Typography,
} from '@mui/material';
import {Check, MoreHorizontal, Plus, Search} from 'lucide-react';
import {materialMenuPaper} from './material-menu';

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
  currentKey, icon, onSelect, onManage, children, actions,
}: Props) {
  const searchable = entries.length > 6;
  const query = searchable ? search.trim().toLocaleLowerCase() : '';
  const visible = entries.filter(item => item.label.toLocaleLowerCase().includes(query));
  useEffect(() => {
    if ((!open || !searchable) && search) onSearch('');
  }, [open, searchable, search, onSearch]);

  return <Popover open={open} anchorEl={anchor} onClose={onClose}
    anchorOrigin={{vertical:'bottom', horizontal:'left'}} transformOrigin={{vertical:'top', horizontal:'left'}}
    slotProps={{paper:{id, role:'dialog', 'aria-label':labels.dialog, sx:{
      ...materialMenuPaper, mt:.5, width:316, display:'flex', flexDirection:'column', overflow:'hidden',
    }}}}>
    <Box sx={{px:1.75, py:1.25, display:'flex', alignItems:'center', gap:1, flexShrink:0}}>
      <Typography variant="subtitle2" sx={{flex:1}}>{title}</Typography>
      {headerAction}
    </Box>
    {searchable && <Box sx={{px:1, pb:1, flexShrink:0}}>
      <TextField fullWidth size="small" label={labels.search} value={search} onChange={event => onSearch(event.target.value)}
        slotProps={{input:{startAdornment:<InputAdornment position="start"><Search size={18}/></InputAdornment>}}}/>
    </Box>}
    <List aria-label={labels.list} sx={{pt:0, px:.75, pb:.5, minHeight:0, maxHeight:280, overflowY:'auto'}}>
      {visible.map(({key, label, disabled, manageDisabled, editor}) => {
        const selected = key === currentKey;
        const manage = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (!manageDisabled) onManage(event, key);
        };
        return <ListItem key={key} disablePadding onContextMenu={editor ? undefined : manage}
          sx={{borderRadius:'8px', mb:.5, overflow:'hidden'}}
          secondaryAction={editor ? undefined :
            <IconButton size="small" aria-haspopup="menu" aria-label={labels.manage + ' ' + label}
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
  </Popover>;
}

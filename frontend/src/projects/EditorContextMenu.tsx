import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {
  Button, Divider, Fade, ListItemIcon, ListItemText, Menu, MenuItem, MenuList, Paper, Popper,
  Typography, useTheme,
} from '@mui/material';
import {Check, ChevronRight} from 'lucide-react';
import {backOnKey, focusMenuPage, MenuBack, menuPageStyle, useCompactMenu} from '../ui/MenuPage';
import {DropDownIcon} from '../ui/menu-trigger';
import {materialMenuPaper, materialMenuList} from '../ui/material-menu';

export interface EditorMenuEntry {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  shortcut?: string;
  panelOpen?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  children?: EditorMenuEntry[];
  action?: () => void;
}

export type MenuPosition = {left: number; top: number};
type Branch = {id: string; anchor: HTMLElement | null; keyboard: boolean; scrollTop: number};

export function EditorMenuButton({label, entries, icon}: {
  label: string; entries: EditorMenuEntry[]; icon?: ReactNode;
}) {
  const [position, setPosition] = useState<MenuPosition | null>(null);
  useEffect(() => { if (!entries.length) setPosition(null); }, [entries.length]);
  const show = (button: HTMLElement) => {
    const {left, bottom} = button.getBoundingClientRect();
    setPosition({left, top: bottom + 4});
  };
  if (!entries.length) return null;
  return <>
    <Button aria-haspopup="menu" aria-expanded={!!position} size="small" color="inherit"
      startIcon={icon} endIcon={<DropDownIcon open={!!position}/>} className="editor-menu-button"
      onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); show(event.currentTarget); }
      }}
      onClick={event => show(event.currentTarget)}>
      {label}
    </Button>
    <EditorContextMenu position={position} entries={entries} label={label} onClose={() => setPosition(null)}/>
  </>;
}

// Keep the path, never a snapshot of handlers. A scene can change while the menu is open.
export default function EditorContextMenu({position, entries, onClose, label}: {
  position: MenuPosition | null; entries: EditorMenuEntry[]; onClose: () => void; label: string;
}) {
  const theme = useTheme();
  const compact = useCompactMenu();
  const visible = !!position && entries.length > 0;
  const [path, setPath] = useState<Branch[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const restore = useRef<Branch>();
  const branches: Array<Branch & {label: string; entries: EditorMenuEntry[]}> = [];
  let current = entries;
  for (const branch of path) {
    // A compact page unmounts its parent rows. Never pass those anchors to a
    // desktop popper after a resize, or reopen a stale path after dismissal.
    if (!visible || compact !== (branch.anchor === null)) break;
    const parent = current.find(entry => entry.id === branch.id);
    if (parent?.disabled || !parent?.children?.length) break;
    current = parent.children;
    branches.push({...branch, label: parent.label, entries: current});
  }
  const depth = branches.length;
  useLayoutEffect(() => {
    const previous = restore.current ?? path[depth];
    restore.current = undefined;
    if (path.length !== depth) setPath(path.slice(0, depth));
    if (!visible || !list.current || (!previous && (!compact || !depth))) return;
    if (!compact && depth) {
      previous?.anchor?.focus();
      return;
    }
    if (paper.current) paper.current.scrollTop = previous?.scrollTop ?? 0;
    focusMenuPage(list.current, previous?.id);
  }, [compact, depth, path, visible]);
  const close = () => {setPath([]); onClose();};
  const back = (index: number) => {
    setPath(previous => previous.slice(0, index));
    if (compact) restore.current = branches[index];
    else branches[index]?.anchor?.focus();
  };
  function open(entry: EditorMenuEntry, anchor: HTMLElement, depth: number, keyboard = false) {
    const branch = entry.children?.length && !entry.disabled
      ? {id:entry.id, anchor:compact ? null : anchor, keyboard, scrollTop:paper.current?.scrollTop ?? 0}
      : null;
    setPath(previous => [...previous.slice(0, depth), ...(branch ? [branch] : [])]);
  }
  const surface = {...materialMenuPaper, minWidth: 'min(208px, calc(100vw - 32px))',
    maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto' as const};
  function items(list: EditorMenuEntry[], depth: number) {
    const hasIcons = list.some(entry => entry.icon);
    return list.flatMap((entry, index) => {
      const nested = !!entry.children?.length;
      const expanded = nested && branches[depth]?.id === entry.id;
      const disabled = entry.disabled || !!entry.children && !nested;
      return [
        ...(index > 0 && entry.dividerBefore ? [<Divider key={'divider-' + entry.id} component="li"/>] : []),
        <MenuItem key={depth + '-' + entry.id} aria-label={entry.label} disabled={disabled}
          aria-haspopup={nested ? 'menu' : undefined} aria-expanded={nested ? expanded : undefined}
          data-entry-id={entry.id} selected={expanded}
          aria-description={entry.panelOpen === undefined ? undefined : entry.panelOpen ? '已打开' : '未打开'}
          sx={{color: entry.danger ? 'error.main' : 'text.primary'}}
          onMouseEnter={event => {if (!compact) open(entry, event.currentTarget, depth);}}
          onKeyDown={event => {
            if (event.key === 'ArrowRight' && nested && !disabled) {
              event.preventDefault(); event.stopPropagation(); open(entry, event.currentTarget, depth, true);
            }
          }}
          onClick={event => {
            if (disabled) return;
            if (nested) open(entry, event.currentTarget, depth, true);
            else {
              // Restore menu focus first, so an inline name editor can take focus without an immediate blur.
              flushSync(close);
              entry.action?.();
            }
          }}>
          {hasIcons && <ListItemIcon sx={entry.danger ? {color:'error.main'} : undefined}>{entry.icon}</ListItemIcon>}
          <ListItemText sx={{whiteSpace:'normal', overflowWrap:'anywhere'}}>{entry.label}</ListItemText>
          {entry.shortcut && <Typography component="span" variant="caption"
            sx={{ml:1.5, color:'text.secondary', whiteSpace:'nowrap', fontSize:12}}>{entry.shortcut}</Typography>}
          {entry.panelOpen && <Check size={17} strokeWidth={2.25} color={theme.palette.primary.main} aria-hidden/>}
          {nested && <ChevronRight size={16} style={{flexShrink:0}}/>}
        </MenuItem>,
      ];
    });
  }
  const last = compact ? branches.at(-1) : undefined;
  const previousPage = () => back(depth - 1);
  const page = compact && position && entries.some(entry => entry.children?.length) ? menuPageStyle(position) : undefined;
  return <>
    <Menu disableEnforceFocus={!compact && !!branches.length}
      open={visible} anchorReference={page ? 'none' : 'anchorPosition'} anchorPosition={position || undefined}
      onClose={(_, reason) => {
        if (last && reason === 'escapeKeyDown') previousPage();
        else close();
      }}
      slotProps={{
        list: {ref:list, 'aria-label': last?.label ?? label, onKeyDown: (event: React.KeyboardEvent) => {
          if (last) backOnKey(event, previousPage);
        }},
        paper: {ref:paper, style:page, sx:{...surface, scrollPaddingTop:last ? 52 : 0}},
      }}>
      {last && <MenuBack title={last.label} onBack={previousPage}/>}
      {items(last ? current : entries, last ? branches.length : 0)}
    </Menu>
    {position && !compact && branches.map((branch, index) =>
      <Popper key={index + '-' + branch.id} open anchorEl={branch.anchor} placement="right-start"
        sx={{zIndex:theme.zIndex.modal + index + 1}}
        modifiers={[{name:'offset',options:{offset:[-5,0]}},
          {name:'flip',options:{fallbackPlacements:['left-start','right-end','left-end']}},
          {name:'preventOverflow',options:{padding:8}}]}>
        <Fade in timeout={theme.transitions.duration.shorter}>
          <Paper elevation={3} sx={surface}>
            <MenuList sx={materialMenuList} key={Number(branch.keyboard)}
              autoFocusItem={branch.keyboard} aria-label={branch.label} onKeyDown={event => {
                if (event.key === 'Tab') { event.preventDefault(); close(); }
                else backOnKey(event, () => back(index));
              }}>
              {items(branch.entries, index + 1)}
            </MenuList>
          </Paper>
        </Fade>
      </Popper>)}
  </>;
}

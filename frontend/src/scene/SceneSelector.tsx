import {useEffect, useRef, useState} from 'react';
import {
  Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, ListItemIcon, Menu, MenuItem,
  Tooltip, Typography,
} from '@mui/material';
import {Copy, FileCheck, FileDown, FileUp, FolderInput, FolderOpen, RefreshCw, Undo2} from 'lucide-react';
import {DropDownIcon, menuPosition} from '../ui/menu-trigger';
import SelectionPanel from '../ui/SelectionPanel';

interface Props {
  open: boolean;
  currentKey?: string;
  currentName: string;
  scenes: {key: string; id: string}[];
  busy: boolean;
  dirty: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSelect: (key: string) => void;
  onCreate: (source?: string) => void;
  onRefresh: () => void;
  onValidate: () => void;
  onDiscard: () => void;
  onLoad?: (key: string) => void;
  onImport?: () => void;
  onExport?: () => void;
}

export default function SceneSelector({
  open, currentKey, currentName, scenes, busy, dirty,
  onOpen, onClose, onSelect, onCreate, onRefresh, onValidate, onDiscard, onLoad, onImport, onExport,
}: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState<{key: string; position: ReturnType<typeof menuPosition>}>();
  const [discarding, setDiscarding] = useState(false);
  const entries = currentKey && !scenes.some(scene => scene.key === currentKey)
    ? [{key:currentKey, id:currentName}, ...scenes] : scenes;
  const canSwitch = !busy && !dirty;
  const target = open && menu ? entries.find(item => item.key === menu.key) : undefined;
  const active = !!target && target.key === currentKey;
  useEffect(() => { if (!target) setMenu(undefined); }, [target]);
  useEffect(() => { setDiscarding(false); }, [currentKey, dirty]);
  const close = () => { setMenu(undefined); onClose(); };
  const run = (action: () => void) => () => { close(); action(); };
  return <>
    <Button ref={trigger} aria-label="场景" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? 'scene-selector-panel' : undefined} disabled={!currentKey}
      onClick={onOpen} className="editor-menu-button scene-selector"
      startIcon={<FolderOpen size={17}/>} endIcon={<DropDownIcon open={open}/>}>
      <Typography component="span" variant="body2" title={currentName} noWrap>{currentName}</Typography>
    </Button>
    <SelectionPanel id="scene-selector-panel" open={open} anchor={trigger.current} onClose={close}
      title="项目场景" labels={{dialog:'场景管理', search:'搜索场景', list:'场景列表', empty:'没有匹配的场景', manage:'管理场景'}}
      headerAction={<Tooltip title="刷新项目">
        <span><IconButton size="small" edge="end" aria-label="刷新项目" disabled={busy} onClick={run(onRefresh)}>
          <RefreshCw size={16}/>
        </IconButton></span>
      </Tooltip>}
      search={search} onSearch={setSearch} currentKey={currentKey} icon={<FolderOpen size={20}/>}
      entries={entries.map(({key, id}) => ({
        key, label:id, disabled:busy || (dirty && key !== currentKey), manageDisabled:busy || (dirty && key !== currentKey),
      }))}
      onSelect={key => { close(); if (key !== currentKey && canSwitch) onSelect(key); }}
      onManage={(event, key) => setMenu({key, position:menuPosition(event)})}
      actions={[
        {label:'新建场景', disabled:!canSwitch, onClick:run(() => onCreate())},
        ...(onImport ? [{label:'导入场景', icon:<FileUp size={20}/>, disabled:!canSwitch, onClick:run(onImport)}] : []),
      ]}/>
    <Menu open={!!target} anchorReference="anchorPosition" anchorPosition={menu?.position}
      onClose={() => setMenu(undefined)} slotProps={{list:{'aria-label':'项目场景操作'}}}>
      {target && <MenuItem disabled={!canSwitch} onClick={run(() => onCreate(target.key))}>
        <ListItemIcon><Copy size={18}/></ListItemIcon>复制为新场景
      </MenuItem>}
      {active && <MenuItem disabled={busy} onClick={run(onValidate)}>
        <ListItemIcon><FileCheck size={18}/></ListItemIcon>校验场景
      </MenuItem>}
      {target && onLoad && !dirty && <MenuItem disabled={busy} onClick={run(() => onLoad(target.key))}>
        <ListItemIcon><FolderInput size={18}/></ListItemIcon>加载场景
      </MenuItem>}
      {active && onExport && <MenuItem disabled={busy} onClick={run(onExport)}>
        <ListItemIcon><FileDown size={18}/></ListItemIcon>导出场景
      </MenuItem>}
      {active && dirty && <MenuItem disabled={busy} sx={{color:'error.main'}} onClick={run(() => setDiscarding(true))}>
        <ListItemIcon sx={{color:'inherit'}}><Undo2 size={18}/></ListItemIcon>放弃修改…
      </MenuItem>}
    </Menu>
    <Dialog open={discarding && dirty} onClose={() => setDiscarding(false)} maxWidth="xs" fullWidth
      slotProps={{paper:{sx:{borderRadius:'12px'}}}}>
      <DialogTitle>放弃场景修改？</DialogTitle>
      <DialogContent>“{currentName}”中尚未保存的修改将丢失。</DialogContent>
      <DialogActions>
        <Button autoFocus onClick={() => setDiscarding(false)}>取消</Button>
        <Button color="error" disabled={busy} onClick={() => {setDiscarding(false); onDiscard();}}>放弃修改</Button>
      </DialogActions>
    </Dialog>
  </>;
}

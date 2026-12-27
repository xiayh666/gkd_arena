import {useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {Box, ButtonBase, IconButton, InputBase, ListItemButton, Typography} from '@mui/material';
import {ChevronRight, HardDrive, PackageOpen, Search, SearchX, Terminal, X} from 'lucide-react';
import {useAccount} from '../accounts/account';
import {localInstaller} from '../downloads/installer';
import {findSettings, settingPath, type SettingMatch, type SettingTarget} from './search';
import {settingsPaths, type SettingsSection} from '../application/navigation';
import {ConsoleSettings, StorageSettings} from './Preferences';
import './settings.css';

const categories = [
  {id:'storage', label:'浏览器存储', compact:'存储', Icon:HardDrive},
  {id:'resources', label:'资源中心', compact:'资源', Icon:PackageOpen},
  {id:'console', label:'仿真控制台', compact:'控制台', Icon:Terminal},
] as const;

type Props = {
  section:SettingsSection;
  workspace:boolean;
  storage:boolean;
  navigate:(path:string) => void;
  resources:ReactNode;
};

export default function SettingsPage({section, workspace, storage, navigate, resources}:Props) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLElement>(null);
  const available = categories.filter(({id}) => id === 'console' ? workspace : id === 'storage' ? storage : true);
  const term = query.trim().toLowerCase();
  const account = useAccount();
  const matches = findSettings(term, {
    workspace, storage, library:!!account, server:!account && localInstaller(location.hostname),
  });
  const pending = useRef<{section:SettingsSection; target:SettingTarget} | null>(null);
  function open(id:SettingsSection) {
    setQuery('');
    if (id !== section) navigate(settingsPaths[id]);
  }
  function select(match:SettingMatch) {
    pending.current = match;
    setQuery('');
    navigate(settingPath(match));
  }
  useLayoutEffect(() => {
    const goal = pending.current;
    if (!goal || term || section !== goal.section) return;
    pending.current = null;
    const row = content.current?.querySelector<HTMLElement>(`[data-setting="${goal.target}"]`);
    const control = row?.querySelector<HTMLElement>('[role="combobox"],button:enabled');
    (control ?? row ?? content.current)?.focus();
    if (row) row.scrollIntoView?.({block:'nearest'});
  }, [term, section]);
  function clear() {
    setQuery('');
    input.current?.focus();
  }
  useLayoutEffect(() => {
    setQuery('');
    if (content.current) content.current.scrollTop = 0;
  }, [section]);
  return <div className="preferences">
    <header className="preferences-header">
      <Typography component="h1" sx={{fontSize:22, fontWeight:500, whiteSpace:'nowrap'}}>设置</Typography>
      <div className="preferences-search" role="search" aria-label="搜索设置">
        <Search size={20} aria-hidden/>
        <InputBase type="search" inputRef={input} value={query} fullWidth placeholder="搜索设置"
          inputProps={{'aria-label':'搜索设置', maxLength:128}}
          onChange={e => setQuery(e.target.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              clear();
            }
            if (event.key === 'Enter' && term && matches.length) {
              event.preventDefault();
              select(matches[0]);
            }
          }}/>
        {query && <IconButton aria-label="清除搜索" size="small" onClick={clear}><X size={18}/></IconButton>}
      </div>
    </header>
    <nav className="preferences-nav" aria-label="设置分类">
      {available.map(({id, Icon, label, compact}) =>
        <ListItemButton key={id} aria-label={label} selected={section === id && !term}
          aria-current={section === id ? 'page' : undefined} onClick={() => open(id)}>
          <Icon size={19} aria-hidden/>
          <span>{label}</span><span className="compact-name">{compact}</span>
        </ListItemButton>)}
    </nav>
    <Box component="main" ref={content} tabIndex={-1} className="preferences-main">
      {term && <section className="preferences-inner" aria-label="搜索结果">
        <h2>搜索结果</h2>
        {matches.length ? <div className="preferences-group">
          {matches.map(match => {
            const {Icon, label} = categories.find(category => category.id === match.section)!;
            return <ButtonBase key={match.target} className="preferences-link" onClick={() => select(match)}>
              <Icon size={19} aria-hidden/><span>{match.label}<small>{label}</small></span><ChevronRight size={18} aria-hidden/>
            </ButtonBase>;
          })}
        </div> : <div role="status" className="preferences-empty">
          <SearchX size={32} strokeWidth={1.5}/>没有匹配的设置
        </div>}
      </section>}
      {/* Keep the current form, resource filters and scroll container alive while searching. */}
      <div className="preferences-inner" data-section={section} hidden={!!term}>
        {section === 'resources' ? resources : section === 'console' && workspace ? <ConsoleSettings/>
          : section === 'storage' && storage ? <StorageSettings
              openResources={() => navigate(settingsPaths.resources + '?tab=local')}/> : null}
      </div>
    </Box>
  </div>;
}

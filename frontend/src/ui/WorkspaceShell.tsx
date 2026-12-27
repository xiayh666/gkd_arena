import {useEffect, useLayoutEffect, useState} from 'react';
import {flushSync} from 'react-dom';
import {Outlet, useLocation, useNavigate} from 'react-router-dom';
import {Badge, Box, Drawer, IconButton, List, ListItemButton, Tooltip, Typography, useMediaQuery} from '@mui/material';
import {Bot, Cpu, FolderOpen, Menu as NavigationMenu, Settings, Users} from 'lucide-react';
import {AccountMenu} from '../accounts/AccountMenu';
import {useAccount} from '../accounts/account';
import {routesFor, sections, settingsPaths, type Page} from '../application/navigation';
import {PeerStatus} from '../downloads/PeerTransfer';
import {robotRouteMotion} from '../navigation/route-motion';
import {useServices} from './Application';

export const navigation = [
  { id: "projects" as const, label: "项目", Icon: FolderOpen },
  { id: "robots" as const, label: "机器人", Icon: Bot },
  { id: "devices" as const, label: "设备", Icon: Cpu },
  { id: "users" as const, label: "用户管理", Icon: Users },
  { id: "settings" as const, label: "设置", Icon: Settings },
];

// Only the outlet changes on navigation. The drawer, focus and Material
// ripples stay attached to the same DOM nodes while a page loads or changes.
export function WorkspaceShell() {
  const account = useAccount();
  const {workspace, pages} = routesFor(account?.user);
  const [section, item] = useLocation().pathname.toLowerCase().split('/').slice(1);
  const page = pages.find(id => id === section);
  const layout = page === 'settings' ? 'settings' : item && sections.some(id => id === page) ? 'detail' : 'directory';
  const changeRoute = useWorkspaceRoute();
  const [override, setOverride] = useState<boolean>();
  const narrow = useMediaQuery('(max-width:899px)');
  const [mobileOpen, setMobileOpen] = useState(false);
  const expanded = !narrow && (override ?? (workspace && layout === 'directory'));
  const width = expanded ? 240 : narrow ? 64 : 80;
  useLayoutEffect(() => setOverride(undefined), [layout]);
  useEffect(() => { if (!narrow) setMobileOpen(false); }, [narrow]);
  const open = (target:Page) => {
    setMobileOpen(false);
    changeRoute(target === 'settings' ? (workspace ? settingsPaths.storage : settingsPaths.resources) : '/' + target);
  };
  const paper = {boxSizing:'border-box', bgcolor:'#f7f2fa', border:0, overflowX:'hidden'};
  const resize = 'width var(--motion-layout) var(--motion-standard)';
  return <Box className="workspace-shell" sx={{display:'flex', '--navigation-width':width+'px'}}>
    <Drawer variant="permanent" open sx={{
      width:'var(--navigation-width)', transition:resize, flexShrink:0,
      '& .MuiDrawer-paper':{...paper, width:'var(--navigation-width)',
        transition:resize, viewTransitionName:'workspace-navigation'},
    }}>
      <WorkspaceNavigation page={page} narrow={narrow} expanded={expanded} onNavigate={open}
        onToggle={()=> narrow ? setMobileOpen(true) : setOverride(!expanded)}/>
    </Drawer>
    {narrow && <Drawer variant="temporary" open={mobileOpen} onClose={()=>setMobileOpen(false)}
      sx={{zIndex:theme=>theme.zIndex.modal, '& .MuiDrawer-paper':{...paper, width:240}}}>
      <WorkspaceNavigation page={page} narrow expanded onNavigate={open} onToggle={()=>setMobileOpen(false)}/>
    </Drawer>}
    <Box sx={{flex:1, minWidth:0}}><Outlet/></Box>
  </Box>;
}

export function useWorkspaceRoute() {
  const app = useServices();
  const navigate = useNavigate();
  const location = useLocation();
  const changeRoute=(path:string)=>{
    if(path===location.pathname+location.search)return;
    const robotLink=location.pathname.startsWith('/robots')&&path.startsWith('/robots')&&location.pathname!==path;
    const deviceLink=location.pathname.startsWith('/devices')&&path.startsWith('/devices')&&location.pathname!==path;
    document.documentElement.dataset.robotTransition=String(robotLink);
    if((robotLink||deviceLink)&&!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
      const id = (deviceLink ? 'device:' : '') + decodeURIComponent(path.split('/')[2] || location.pathname.split('/')[2] || '');
      app.dispatch(robotRouteMotion(() => flushSync(() => navigate(path)), id));
    }else navigate(path);
  };
  return changeRoute;
}

function WorkspaceNavigation({page, expanded, narrow, onToggle, onNavigate}: {
  page?:Page; expanded:boolean; narrow:boolean; onToggle:()=>void; onNavigate:(page:Page)=>void;
}) {
  const account = useAccount();
  const access = routesFor(account?.user);
  const entries = navigation.filter(({id}) => access.pages.includes(id));
  return <>
      <Box
        sx={{
          height: 64,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          px: narrow && !expanded ? 1 : 2,
          gap: 1.5,
        }}
      >
        <Tooltip title={expanded ? "收起导航" : "展开导航"} placement="right">
          <IconButton
            aria-label={expanded ? "收起导航" : "展开导航"}
            onClick={onToggle}
            sx={{
              width: 48,
              height: 48,
              color: "text.secondary",
              flexShrink: 0,
            }}
          >
            <NavigationMenu size={24} />
          </IconButton>
        </Tooltip>
        {expanded && (
          <Typography
            variant="subtitle2"
            sx={{ fontWeight: 600, whiteSpace: "nowrap" }}
          >
            {account && account.user.access !== 'workspace' ? 'GKD Arena' : '工作空间'}
          </Typography>
        )}
      </Box>
      <List
        component="nav"
        aria-label="主导航"
        sx={{
          flex: "1 1 auto",
          minHeight: 0,
          overflowY: "auto",
          px: narrow && !expanded ? 0.5 : 1.5,
          py: 2,
          display: "flex",
          flexDirection: "column",
          gap: 1,
          "@media (max-height: 540px)": {gap:.5, pt:.5},
        }}
      >
        {entries.map(({ id, label, Icon }) => {
          const active = page === id;
          return (
            <ListItemButton
              key={id}
              aria-label={label}
              aria-current={active ? "page" : undefined}
              selected={active}
              onClick={() => onNavigate(id)}
              sx={{
                flex: "0 0 auto",
                mt: id === "settings" ? "auto" : 0,
                minHeight: expanded ? 56 : 72,
                transition:"min-height var(--motion-layout) var(--motion-standard), border-radius var(--motion-layout) var(--motion-standard), background-color var(--motion-fast) var(--motion-standard)",
                borderRadius: expanded ? "28px" : "16px",
                px: expanded ? 2 : 0,
                py: expanded ? 1 : 1.5,
                "@media (max-height: 540px)": { minHeight: expanded ? 44 : 52, py: 0.25, gap:expanded ? 1.5 : 0 },
                flexDirection: expanded ? "row" : "column",
                justifyContent: expanded ? "flex-start" : "center",
                gap: expanded ? 1.5 : 0.5,
                color: active ? "#1d192b" : "#49454f",
                "&.Mui-selected": {
                  bgcolor: expanded ? "#e8def8" : "transparent",
                },
                "&:hover": { bgcolor: "rgba(29,27,32,.08)" },
                "&.Mui-selected:hover": {
                  bgcolor: expanded ? "#e0d6ef" : "rgba(29,27,32,.08)",
                },
                "&.Mui-focusVisible": {
                  outline: "2px solid #6750a4",
                  outlineOffset: 2,
                },
              }}
            >
              <Box
                sx={{
                  width: expanded ? 24 : 56,
                  height: 32,
                  flexShrink: 0,
                  display: "grid",
                  placeItems: "center",
                  borderRadius: "16px",
                  transition: "background-color var(--motion-fast) var(--motion-standard)",
                  bgcolor: !expanded && active ? "#e8def8" : "transparent",
                }}
              >
                {id==='users'&&account?.pending ? <Badge badgeContent={account.pending} color="primary" max={99}>
                  <Icon size={24} strokeWidth={active ? 2.2 : 1.8} />
                </Badge> : <Icon size={24} strokeWidth={active ? 2.2 : 1.8} />}
              </Box>
              <Typography
                component="span"
                sx={{
                  fontSize: expanded ? 14 : 12,
                  lineHeight: expanded ? "20px" : "16px",
                  fontWeight: active ? 600 : 500,
                  letterSpacing: ".1px",
                  whiteSpace: "nowrap",
                }}
              >
                {label}
              </Typography>
            </ListItemButton>
          );
        })}
      </List>
      {account&&<Box sx={{mx:1.5,pt:1,mb:1.5,borderTop:1,borderColor:'divider',display:'flex',flexDirection:expanded?'row-reverse':'column',alignItems:'center'}}>
        <PeerStatus/>
        <Box sx={{minWidth:0,width:'100%'}}><AccountMenu expanded={expanded}/></Box>
      </Box>}
  </>;
}

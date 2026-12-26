import {hosted,offlineMessage,peer} from './downloads/peer';
import {PeerDownloads, PeerStatus} from './downloads/PeerTransfer';
import {AccountMenu} from './accounts/AccountMenu';
import {useAccount} from './accounts/account';
import {Members} from './accounts/Members';
import {LaunchProgress} from './accounts/LaunchProgress';
import {Badge, useMediaQuery} from '@mui/material';
import {Users} from 'lucide-react';
import {robotKey} from './robots/robot-definition';
import {createContext, lazy, Suspense, useContext, useSyncExternalStore, type ReactNode} from "react";
import {browserWorker} from "./simulation/engine";
const ObstacleExperiment=lazy(()=>import("./navigation/ObstacleExperiment"));
import ResourceCenter from "./downloads/ResourceCenter";
const NucDevices=lazy(()=>import("./vehicle/NucDevices"));
const DeviceWorkspace=lazy(()=>import("./devices/DeviceWorkspace"));
import {robotRouteMotion} from "./navigation/route-motion";
import {flushSync} from "react-dom";
import RobotWorkspace from "./robots/RobotWorkspace";
import {
  createBrowserRouter,
  RouterProvider,
  useBlocker,
  type BlockerFunction,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useParams,
  useLocation,
} from "react-router-dom";
import { Notifications, useNotifications } from "./ui/notifications";
import ProjectWorkspace from "./projects/ProjectWorkspace";
import {
  AppBar,
  IconButton,
  Toolbar,
  Typography,
  Chip,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Drawer,
  Tooltip,
  Box,
  Stack,
  Button,
} from "@mui/material";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Menu as NavigationMenu,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronLeft,
  FolderOpen,
  Bot,
  Cpu,
  PackageOpen,
  RefreshCw,
  Play,
  Square,
  ChevronRight,
  Layers,
  Activity,
} from "lucide-react";
import { request, type Status, type Operation } from "./api";
import type { Catalog, Workspace } from "./api";
type Page = "projects" | "robots" | "devices" | "resources" | "users";
const navigation = [
  { id: "projects" as const, label: "项目", Icon: FolderOpen },
  { id: "robots" as const, label: "机器人", Icon: Bot },
  { id: "devices" as const, label: "设备", Icon: Cpu },
  { id: "users" as const, label: "用户管理", Icon: Users },
  { id: "resources" as const, label: "下载中心", Icon: PackageOpen },
];
function WorkspaceNavigation({
  page,
  expanded: preferredExpanded,
  onToggle: toggleDesktop,
  onNavigate,
}: {
  page: Page;
  expanded: boolean;
  focused: boolean;
  onToggle: () => void;
  onNavigate: (page: Page) => void;
}) {
  const account = useAccount();
  const narrow = useMediaQuery('(max-width:899px)') && !!account;
  const [mobileOpen,setMobileOpen] = useState(false);
  const expanded = narrow ? mobileOpen : preferredExpanded;
  const overlay = narrow && mobileOpen;
  const width = expanded ? 240 : narrow ? 64 : 80;
  const onToggle = narrow ? () => setMobileOpen(open=>!open) : toggleDesktop;
  useEffect(()=>{if (!narrow) setMobileOpen(false)},[narrow]);
  const entries = navigation.filter(({id})=>id==='users'?account?.user.owner:
    id==='resources'||!account||account.user.access==='workspace');
  return (
    <Drawer
      variant={overlay ? 'temporary' : 'permanent'}
      open
      onClose={()=>setMobileOpen(false)}
      sx={{
        width:overlay ? 'auto' : width,
        transition:"width var(--motion-layout) var(--motion-standard)",
        flexShrink: 0,
        "& .MuiDrawer-paper": {
          width,
          transition:"width var(--motion-layout) var(--motion-standard)",
          boxSizing: "border-box",
          bgcolor: "#f7f2fa",
          border: 0,
          overflowX: "hidden",
          viewTransitionName:"workspace-navigation",
        },
      }}
    >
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
          flex: "1 0 auto",
          px: narrow && !expanded ? 0.5 : 1.5,
          py: 2,
          display: "flex",
          flexDirection: "column",
          gap: 1,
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
              onClick={() => {setMobileOpen(false);onNavigate(id)}}
              sx={{
                flex: "0 0 auto",
                mt: id === "resources" ? "auto" : 0,
                minHeight: expanded ? 56 : 72,
              transition:"min-height var(--motion-layout) var(--motion-standard), border-radius var(--motion-layout) var(--motion-standard), background-color var(--motion-fast) var(--motion-standard)",
                borderRadius: expanded ? "28px" : "16px",
                px: expanded ? 2 : 0,
                py: expanded ? 1 : 1.5,
                "@media (max-height: 440px)": { minHeight: 56, py: 0.5 },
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
    </Drawer>
  );
}
const WorkspaceLoading = createContext<ReactNode>(null);
export default function App({loading}:{loading?:ReactNode}={}) {
  const [router,setRouter] = useState<ReturnType<typeof createBrowserRouter>>();
  useLayoutEffect(()=>{
    const routes = createBrowserRouter([{path:"*",element:<AppRoutes/>}]);
    setRouter(routes);
    return ()=>routes.dispose();
  },[]);
  return <WorkspaceLoading.Provider value={loading}>
    {router && <RouterProvider router={router} useTransitions={false}/>}
  </WorkspaceLoading.Provider>;
}
function AppRoutes() {
  const loading = useContext(WorkspaceLoading);
  const account=useAccount();
  const workspace=!account || account.user.access==='workspace';
  const pending=(page:Page)=>loading&&<DirectoryPage page={page} loading={loading}/>;
  return (
      <Notifications>
        <PeerDownloads>
        <Routes>
          {workspace&&<Route path="/experiments/obstacles" element={pending("projects")||<Suspense fallback={<LaunchProgress done={5} label="正在加载避障实验"/>}><ObstacleExperiment/></Suspense>} />}
          {account?.user.owner&&<Route path="/users" element={<DirectoryPage page="users"/>}/>}
          {['/','/login','/register','/index.html'].map(path=><Route key={path} path={path} element={<Navigate to={workspace?'/projects':'/resources'} replace/>}/>)}
          <Route path="/resources" element={pending("resources")||<DirectoryPage page="resources"/>}/>
          {workspace&&["projects", "robots", "devices"].map((section) => (
            <Route
              key={section}
              path={"/" + section + "/:item?"}
              element={pending(section as Page)||<Workbench />}
            />
          ))}
          <Route
            path="*"
            element={account?<Navigate to={workspace?'/projects':'/resources'} replace/>:
              <Box sx={{ p: 4 }}>
                <Typography variant="h5">页面不存在</Typography>
                <Button href="/projects">返回项目</Button>
              </Box>
            }
          />
        </Routes>
        </PeerDownloads>
      </Notifications>
  );
}
function DirectoryPage({page,loading}:{page:Page;loading?:ReactNode}) {
  const account=useAccount();
  const [expanded,setExpanded]=useState(!account || account.user.access==='workspace');
  const navigate=useNavigate();
  const navigation=<WorkspaceNavigation page={page} focused={false}
    expanded={expanded} onToggle={()=>setExpanded(v=>!v)} onNavigate={id=>navigate("/"+id)}/>;
  if(loading)return <Box sx={{display:'flex'}}>{navigation}<Box component="main" sx={{flex:1,minWidth:0}}>{loading}</Box></Box>;
  return page==='users'?<Members navigation={navigation}/>:<ResourceCenter navigation={navigation}/>;
}
function Workbench() {
  const link=useSyncExternalStore(peer.subscribe,peer.snapshot);
  const offline=hosted&&link==='failed';
  const notify = useNotifications();
  const simulationActive = useRef(false);
  const onSimulationChange = useCallback((active:boolean)=>{simulationActive.current=active;},[]);
  // Block in-app navigation, including Back/Forward. A document reload
  // disposes the current worker through pagehide and never enters this guard.
  const blocker = useBlocker(useCallback<BlockerFunction>(({currentLocation,nextLocation})=>
    simulationActive.current && currentLocation.pathname!==nextLocation.pathname,[]));
  useEffect(()=>{
    if(blocker.state!=='blocked')return;
    notify("请先停止仿真，再切换页面。","warning");
    blocker.reset();
  },[blocker,notify]);
  const connectionState = useRef<boolean | null>(null),
    catalogFailure = useRef<string | null>(null);
  const navigate = useNavigate(),
    location = useLocation(),
    { item } = useParams();
  const page = location.pathname.split("/")[1] as Page,
    selected = item ?? null;
  const query=new URLSearchParams(location.search);
  const computers=page==='devices'&&query.get('type')==='nuc';
  const changeRoute=(path:string)=>{
    if(path===location.pathname+location.search)return;
    const robotLink=location.pathname.startsWith('/robots')&&path.startsWith('/robots')&&location.pathname!==path;
    const deviceLink=location.pathname.startsWith('/devices')&&path.startsWith('/devices')&&location.pathname!==path;
    document.documentElement.dataset.robotTransition=String(robotLink);
    if((robotLink||deviceLink)&&!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
      robotRouteMotion(()=>flushSync(()=>navigate(path)), (deviceLink?'device:':'')+decodeURIComponent((path.split('/')[2] || location.pathname.split('/')[2] || '')));
    }else navigate(path);
  };
  const setPage = (target: Page) => changeRoute("/" + target);
  const setSelected = (value: string | null) =>
    changeRoute("/" + page + (value ? "/" + encodeURIComponent(value) : ""));
  const focused = !!selected && (page === "projects" || page === "robots" || page === "devices");
  const [navigationOverride, setNavigationOverride] = useState<boolean | null>(
    null,
  );
  useEffect(() => setNavigationOverride(null), [focused]);
  const navigationExpanded = navigationOverride ?? !focused;
  const navigationPanel = (
    <WorkspaceNavigation
      key="workspace-navigation"
      page={page}
      expanded={navigationExpanded}
      focused={focused}
      onToggle={() => setNavigationOverride(!navigationExpanded)}
      onNavigate={setPage}
    />
  );
  const [robotCategory, setRobotCategory] = useState("component");
  const [status, setStatus] = useState<Status | null>(null),
    [connected, setConnected] = useState(false),
    [busy, setBusy] = useState(false),
    [catalog, setCatalog] = useState<Catalog | null>(null),
    [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [projects,setProjects]=useState<{id:string}[]>([]);
  const [catalogError,setCatalogError]=useState(false);
  const [statusError,setStatusError]=useState(false);
  useLayoutEffect(()=>{
    if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
    const content=document.querySelector<HTMLElement>('main .page-content')||document.querySelector<HTMLElement>('main');
    if(!content||typeof content.animate!=='function')return;
    // Animate only the module contents. Navigation remains a live, opaque surface.
    const frames=[{opacity:0,transform:'translateX(16px)'},{opacity:1,transform:'translateX(0)'}];
    content.dataset.moduleMotion='entering';
    const animation=content.animate(frames,{duration:250,easing:'cubic-bezier(.05,.7,.1,1)'});
    animation.finished.catch(()=>{}).finally(()=>{delete content.dataset.moduleMotion;});
    return()=>{animation.cancel();delete content.dataset.moduleMotion;};
  },[page,!!catalog,!!status?.scene]);
  const models = catalog?.device_models ?? [];
  const loading = useRef(false),
    mounted = useRef(true),
    operationLock = useRef(false);
  const refresh = useCallback(async () => {
    if (hosted || loading.current) return;
    loading.current = true;
    try {
      const data = await request<Status>("status");
      if (mounted.current) {
        setStatus(data);
        setStatusError(false);
        setConnected(true);
        if (connectionState.current === false)
          notify("运行服务已重新连接", "success");
        connectionState.current = true;
      }
    } catch (e) {
      if (mounted.current) {
        setConnected(false);
        setStatusError(true);
        if (connectionState.current !== false)
          notify(hosted && peer.snapshot()==='failed'?offlineMessage:"连接已中断，请检查运行服务。", "warning");
        connectionState.current = false;
      }
    } finally {
      loading.current = false;
    }
  }, [notify]);
  const refreshCatalog = useCallback(async () => {
    try {
      const [data, project, directory] = await Promise.all([
        request<Catalog>("catalog"),
        request<Workspace>("project"),
        request<{projects:{id:string}[]}>("directory").catch(()=>null),
      ]);
      if (mounted.current) {
        if (hosted) setConnected(true);
        setCatalog(data);
        setCatalogError(false);
        setWorkspace(project);
        setProjects(directory?.projects ?? [{id:project.id}]);
        catalogFailure.current = null;
      }
    } catch (e) {
      if (mounted.current) {
        const message = e instanceof Error ? e.message : String(e);
        if (catalogFailure.current !== message && (!hosted||peer.snapshot()!=='failed'))
          notify("内容目录加载失败：" + message, "error");
        catalogFailure.current = message;
        if (hosted) setConnected(false);
        setCatalogError(true);
      }
    }
  }, [notify]);
  useEffect(() => {
    mounted.current = true;
    if(computers){
      return ()=>{mounted.current=false;};
    }
    void refresh();
    void refreshCatalog();
    const reconnected=hosted?peer.subscribe(()=>{
      if(peer.snapshot()==='connected' && (connectionState.current===false||catalogFailure.current)){
        void refresh();void refreshCatalog();
      }
    }):undefined;
    const timer = setInterval(() => {
      if (!document.hidden && !operationLock.current && (!hosted||peer.snapshot()!=='failed')) void refresh();
    }, 2000);
    return () => {
      mounted.current = false;
      reconnected?.();
      clearInterval(timer);
    };
  }, [refresh, refreshCatalog,computers]);
  const actionSequence = useRef(0);
  const webots = status?.capabilities?.includes('webots_physics') ?? false;
  const cancelling = useRef(false);
  async function operate(path: string, label: string) {
    const stopDuringStart = webots && path === 'scene/stop' && status?.scene.phase === 'starting' && !cancelling.current;
    if (hosted || (operationLock.current && !stopDuringStart) || !connected) return;
    const sequence = ++actionSequence.current;
    cancelling.current = stopDuringStart;
    operationLock.current = true;
    setBusy(true);

    try {
      let op = await request<Operation>(path, "POST");
      while (op.state === "queued" || op.state === "running") {
        if (!mounted.current || sequence !== actionSequence.current) return;
        if (webots && path === 'scene/start') void refresh();
        await new Promise((r) => setTimeout(r, 500));
        if (!mounted.current || sequence !== actionSequence.current) return;
        op = await request<Operation>(
          "operations/" + encodeURIComponent(op.id),
        );
      }
      if (sequence !== actionSequence.current) return;
      if (op.state !== "completed") throw Error(op.message || "操作失败");
      notify(label + "：完成", "success");
    } catch (e) {
      if (mounted.current && sequence === actionSequence.current)
        notify(
          label + "：" + (e instanceof Error ? e.message : String(e)),
          "error",
        );
    } finally {
      if (sequence === actionSequence.current) {
        operationLock.current = false;
        cancelling.current = false;
        if (mounted.current) {
          setBusy(false);
          void refresh();
        }
      }
    }
  }
  const scene = hosted && workspace ? {
      id:workspace.loaded_scene, phase:'configured', physics_running:false, competition_enabled:false, robots:[],
    } : status?.scene,
    title = navigation.find((n) => n.id === page)!.label,
    disabled = busy || !connected;
  if(computers)return <Suspense fallback={<LaunchProgress embedded done={5} label="正在加载设备工具"/>}>
    <NucDevices navigation={navigationPanel} expanded={navigationExpanded}/>
  </Suspense>;
  const unknown =
    selected &&
    ((page === "projects" && workspace && selected !== workspace.id && !projects.some(p=>p.id===selected)) ||
      (page === "robots" &&
        catalog &&
        !catalog.robots.some(
          (r) =>
            robotKey(r) === selected,
        )) ||
      (page === "devices" &&
        catalog &&
        !models.some((m) => m.name === selected)));
  if (unknown)
    return (
      <Box sx={{ p: 4 }}>
        <Typography variant="h5">内容不存在</Typography>
        <Button onClick={() => setSelected(null)}>返回{title}</Button>
      </Box>
    );
  // Always keep navigation and account actions usable during the first
  // connection. A failed read must not leave an empty workbench indefinitely.
  const missingCatalog = (page==='robots'||page==='projects'||page==='devices')&&!catalog;
  const missingStatus = page==='projects'&&!scene;
  if(hosted && (missingCatalog||missingStatus)){
    const failed=offline||(missingCatalog&&catalogError)||(missingStatus&&statusError);
    if(!failed)return <Box sx={{display:'flex'}}>{navigationPanel}
      <Box component="main" sx={{flex:1,minWidth:0}}>
        <LaunchProgress embedded label={page==='robots'?'正在读取机器人目录':page==='devices'?'正在读取设备目录':missingCatalog?'正在读取项目目录':'正在同步仿真状态'}/>
      </Box>
    </Box>;
    return <Box sx={{display:'flex'}}>{navigationPanel}
      <Stack component="main" role="status" sx={{minHeight:'80dvh',flex:1,minWidth:0,p:3,gap:2,alignItems:'center',justifyContent:'center',textAlign:'center'}}>
        <Activity size={32} />
        <Typography color="text.secondary">{offline?offlineMessage:'暂时无法读取工作空间，请重试'}</Typography>
        <Button variant="outlined" startIcon={<RefreshCw size={16}/>} onClick={()=>{
          setCatalogError(false);setStatusError(false);
          if(missingCatalog || missingStatus)void refreshCatalog();
        }}>重试</Button>
      </Stack>
    </Box>;
  }
  if (page === "projects" && scene && workspace && catalog) {
    const currentProject = selected || workspace?.id || scene.id;
    const browserSimulation=hosted || webots || (!!browserWorker && typeof Worker!=='undefined') || currentProject!==workspace?.id;
    return <ProjectWorkspace key={currentProject} browserSimulation={browserSimulation} scene={scene} catalog={catalog} disabled={disabled} operate={operate}
      onSimulationChange={onSimulationChange} openExperiment={()=>changeRoute('/experiments/obstacles')}
      projects={projects} connected={connected} selected={!!selected} projectId={currentProject}
      available={!!workspace&&!!catalog} onOpen={id=>setSelected(id)} onBack={()=>setSelected(null)}
      onRefresh={()=>{void refresh();void refreshCatalog();}} navigation={navigationPanel} expanded={navigationExpanded} busy={busy}/>;
  }
  if (page === "robots" && catalog)
    return <RobotWorkspace robots={catalog.robots} models={models} selected={selected}
      onOpen={id=>setSelected(id)} onBack={()=>setSelected(null)} category={robotCategory}
      onCategoryChange={setRobotCategory} onRefresh={()=>{void refresh();void refreshCatalog();}}
      navigation={navigationPanel} expanded={navigationExpanded} connected={connected} busy={busy}/>;
  if (page === "devices")
    return <Suspense fallback={<DirectoryPage page="devices" loading={<LaunchProgress embedded done={5} label="正在加载设备面板"/>}/>}><DeviceWorkspace models={models} selected={selected} onSelect={setSelected}
      onModelsChanged={models=>setCatalog(current=>current?{...current,device_models:models}:current)}
      navigation={navigationPanel} expanded={navigationExpanded} connected={connected}/></Suspense>;
  return (
    <Box className="app-shell">
      <AppBar
        position="fixed"
        elevation={0}
        className="app-bar"
        sx={{
          width: `calc(100% - ${navigationExpanded ? 240 : 80}px)`,
          ml: navigationExpanded ? "240px" : "80px",
        }}
      >
        <Toolbar>
          <Layers size={24} />
          <Typography
            variant="h6"
            component="div"
            sx={{ ml: 1.5, flexGrow: 1 }}
          >
            GKD Arena
          </Typography>
          <Chip
            size="small"
            label={connected ? "已连接" : "未连接"}
            color={connected ? "success" : "default"}
          />
        </Toolbar>
      </AppBar>
      {navigationPanel}
      <Box component="main" className="main-content">
        <Toolbar />
        <Box
          key={location.pathname}
          className={
            page === "projects" && selected
              ? "page-content editor-page"
              : "page-content"
          }
        >
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: selected ? "space-between" : "flex-end",
              gap: 2,
              mb: 2,
            }}
          >
            {selected && (
              <IconButton
                aria-label={"返回" + title}
                onClick={() => setSelected(null)}
              >
                <ChevronLeft size={24} />
              </IconButton>
            )}

            <Button
              variant="outlined"
              startIcon={<RefreshCw size={17} />}
              onClick={() => {
                void refresh();
                void refreshCatalog();

              }}
              disabled={busy}
            >
              刷新
            </Button>
          </Box>

          {!status && (
            <Box sx={{ textAlign: "center", py: 8, color: "text.secondary" }}>
              <Activity size={36} />
              <Typography variant="h6" component="h2" sx={{ mt: 2 }}>
                {offline?"暂时无法连接一体机":"等待运行服务"}
              </Typography>
              <Typography variant="body2">
                {offline?offlineMessage:"服务连接后，将显示当前场景及机器人状态。"}
              </Typography>
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  );
}

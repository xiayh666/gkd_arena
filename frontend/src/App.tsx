import {hosted,offlineMessage} from './downloads/peer';
import {PeerDownloads} from './downloads/PeerTransfer';
import {navigation, useWorkspaceRoute, WorkspaceShell} from './ui/WorkspaceShell';
import {useAccount} from './accounts/account';
import {Members} from './accounts/Members';
import {LaunchProgress} from './accounts/LaunchProgress';
import NavigationPrompt from './ui/NavigationPrompt';
import {missingSelection, routesFor, sections, settingsPaths, type Section, type SettingsSection} from './application/navigation';
import {createContext, lazy, Suspense, useContext, type ReactNode} from "react";
import {browserWorker} from "./simulation/engine";
const ObstacleExperiment=lazy(()=>import("./navigation/ObstacleExperiment"));
import {StoragePrompt} from './downloads/StoragePrompt';
import SettingsPage from './settings/SettingsPage';
import ResourceCenter from "./downloads/ResourceCenter";
const NucDevices=lazy(()=>import("./vehicle/NucDevices"));
const DeviceWorkspace=lazy(()=>import("./devices/DeviceWorkspace"));
import RobotWorkspace from "./robots/RobotWorkspace";
import {
  createBrowserRouter,
  RouterProvider,
  Routes,
  Route,
  Navigate,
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
  Box,
  Stack,
  Button,
} from "@mui/material";
import { useEffect, useLayoutEffect, useState } from "react";
import {
  ChevronLeft,
  RefreshCw,
  Layers,
  Activity,
} from "lucide-react";
import {useWorkbench} from './ui/useWorkbench';
const WorkspaceLoading = createContext<ReactNode>(null);
const CatalogError = createContext<string | undefined>(undefined);
export default function App({loading, libraryError}:{loading?:ReactNode; libraryError?:string}={}) {
  const [router,setRouter] = useState<ReturnType<typeof createBrowserRouter>>();
  useLayoutEffect(()=>{
    const routes = createBrowserRouter([{path:"*",element:<AppRoutes/>}]);
    setRouter(routes);
    return ()=>routes.dispose();
  },[]);
  return <WorkspaceLoading.Provider value={loading}>
    <CatalogError.Provider value={libraryError}>
      {router && <RouterProvider router={router} useTransitions={false}/>}
    </CatalogError.Provider>
  </WorkspaceLoading.Provider>;
}
function CatalogNotice() {
  const error = useContext(CatalogError);
  const notify = useNotifications();
  useEffect(() => {
    if (error) notify('资源清单更新失败，继续使用上次的版本。' + error, 'warning');
  }, [notify, error]);
  return null;
}

function AppRoutes() {
  const loading = useContext(WorkspaceLoading);
  const account=useAccount();
  const {admitted, workspace, storage, users, home} = routesFor(account?.user);
  const {pathname, search, hash} = useLocation();
  const navigate = useWorkspaceRoute();
  if (!admitted) return pathname === home ? null : <Navigate to={home} replace/>;
  const pending = loading && <Box component="main" sx={{minWidth:0}}>{loading}</Box>;
  const settings = (section:SettingsSection) => <SettingsPage section={section} workspace={workspace}
    storage={storage} navigate={navigate} resources={loading || <ResourceCenter/>}/>;
  return (
      <Notifications>
        <CatalogNotice/>
        <NavigationPrompt/>
        <PeerDownloads>
        <Routes>
          {workspace&&<Route path="/experiments/obstacles" element={pending||<Suspense fallback={<LaunchProgress done={5} label="正在加载避障实验"/>}><ObstacleExperiment/></Suspense>} />}
          {['/','/login','/register','/index.html'].map(path=><Route key={path} path={path} element={<Navigate to={home} replace/>}/>)}
          <Route element={<WorkspaceShell/>}>
            {users&&<Route path="/users" element={<Members/>}/>}
            <Route path={settingsPaths.storage} element={storage ? settings('storage') : <Navigate to={home} replace/>}/>
            <Route path={settingsPaths.console} element={workspace ? settings('console') : <Navigate to={home} replace/>}/>
            <Route path={settingsPaths.resources} element={settings('resources')}/>
            <Route path="/resources" element={<Navigate replace to={{pathname:settingsPaths.resources, search, hash}}/>}/>
            {workspace&&sections.map(section => (
              <Route
                key={section}
                path={"/" + section + "/:item?"}
                element={pending||<Workbench />}
              />
            ))}
          </Route>
          <Route
            path="*"
            element={account?<Navigate to={home} replace/>:
              <Box sx={{ p: 4 }}>
                <Typography variant="h5">页面不存在</Typography>
                <Button href="/projects">返回项目</Button>
              </Box>
            }
          />
        </Routes>
        {storage && <StoragePrompt/>}
        </PeerDownloads>
      </Notifications>
  );
}
function Workbench() {
  const changeRoute = useWorkspaceRoute();
  const location = useLocation(),
    { item } = useParams();
  const page = location.pathname.split("/")[1] as Section,
    selected = item ?? null;
  const query=new URLSearchParams(location.search);
  const computers=page==='devices'&&query.get('type')==='nuc';
  const setSelected = (value: string | null) =>
    changeRoute("/" + page + (value ? "/" + encodeURIComponent(value) : ""));
  const [robotCategory, setRobotCategory] = useState("component");
  const {snapshot, refresh, retry} = useWorkbench(!computers);
  const {directory, status, linkDown: offline} = snapshot;
  const catalog = directory?.catalog, workspace = directory?.project, projects = directory?.projects ?? [];
  const busy = !!snapshot.command, connected = snapshot.connection === 'online';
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
  const webots = status?.capabilities?.includes('webots_physics') ?? false;
  const scene = hosted && workspace ? {
      id:workspace.loaded_scene, phase:'configured', physics_running:false, competition_enabled:false, robots:[],
    } : status?.scene,
    title = navigation.find((n) => n.id === page)!.label,
    disabled = busy || !connected;
  if(computers)return <Suspense fallback={<LaunchProgress embedded done={5} label="正在加载设备工具"/>}>
    <NucDevices/>
  </Suspense>;
  if (missingSelection(directory, page, selected))
    return (
      <Box sx={{ p: 4 }}>
        <Typography variant="h5">内容不存在</Typography>
        <Button onClick={() => setSelected(null)}>返回{title}</Button>
      </Box>
    );
  // Always keep navigation and account actions usable during the first
  // connection. A failed read must not leave an empty workbench indefinitely.
  const missingCatalog = !catalog;
  const missingStatus = page==='projects'&&!scene;
  if(hosted && (missingCatalog||missingStatus)){
    const failed=offline || !!snapshot.directoryError;
    if(!failed)return <Box sx={{display:'flex'}}>
      <Box component="main" sx={{flex:1,minWidth:0}}>
        <LaunchProgress embedded label={page==='robots'?'正在读取机器人目录':page==='devices'?'正在读取设备目录':missingCatalog?'正在读取项目目录':'正在同步仿真状态'}/>
      </Box>
    </Box>;
    return <Box sx={{display:'flex'}}>
      <Stack component="main" role="status" sx={{minHeight:'80dvh',flex:1,minWidth:0,p:3,gap:2,alignItems:'center',justifyContent:'center',textAlign:'center'}}>
        <Activity size={32} />
        <Typography color="text.secondary">{offline?offlineMessage:'暂时无法读取工作空间，请重试'}</Typography>
        <Button variant="outlined" startIcon={<RefreshCw size={16}/>} onClick={retry}>重试</Button>
      </Stack>
    </Box>;
  }
  if (page === "projects" && scene && workspace && catalog) {
    const browserSimulation=hosted || webots || (!!browserWorker && typeof Worker!=='undefined');
    return <ProjectWorkspace browserSimulation={browserSimulation} scene={scene} catalog={catalog} disabled={disabled}
      openExperiment={()=>changeRoute('/experiments/obstacles')}
      projects={projects} connected={connected} selected={selected} activeProjectId={workspace.id}
      onOpen={id=>setSelected(id)} onBack={()=>setSelected(null)}
      onRefresh={refresh} busy={busy}/>;
  }
  if (page === "robots" && catalog)
    return <RobotWorkspace robots={catalog.robots} models={models} selected={selected}
      onOpen={id=>setSelected(id)} onBack={()=>setSelected(null)} category={robotCategory}
      onCategoryChange={setRobotCategory} onRefresh={refresh}
      connected={connected} busy={busy}/>;
  if (page === "devices")
    return <Suspense fallback={<Box component="main" sx={{minWidth:0}}><LaunchProgress embedded done={5} label="正在加载设备面板"/></Box>}><DeviceWorkspace models={models} selected={selected} onSelect={setSelected}
      connected={connected}/></Suspense>;
  return (
    <Box className="app-shell">
      <AppBar
        position="fixed"
        elevation={0}
        className="app-bar"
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
              onClick={refresh}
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

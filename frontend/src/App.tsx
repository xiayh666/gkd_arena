import {robotKey} from './robot-definition';
import {lazy, Suspense} from "react";
const ObstacleExperiment=lazy(()=>import("./ObstacleExperiment"));
import ResourceCenter from "./ResourceCenter";
import DeviceWorkspace from "./DeviceWorkspace";
import {robotRouteMotion} from "./route-motion";
import {flushSync} from "react-dom";
import RobotWorkspace from "./RobotWorkspace";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useParams,
  useLocation,
} from "react-router-dom";
import { Notifications, useNotifications } from "./notifications";
import ProjectWorkspace from "./ProjectWorkspace";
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
  Card,
  CardContent,
  CardActionArea,
  TableContainer,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
  Avatar,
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
import { request, phase, type Status, type Operation, type Robot } from "./api";
import type { Catalog, Workspace } from "./api";
type Page = "projects" | "robots" | "devices" | "resources";
const navigation = [
  { id: "projects" as const, label: "项目", Icon: FolderOpen },
  { id: "robots" as const, label: "机器人", Icon: Bot },
  { id: "devices" as const, label: "设备", Icon: Cpu },
  { id: "resources" as const, label: "资源包", Icon: PackageOpen },
];
function WorkspaceNavigation({
  page,
  expanded,
  onToggle,
  onNavigate,
}: {
  page: Page;
  expanded: boolean;
  focused: boolean;
  onToggle: () => void;
  onNavigate: (page: Page) => void;
}) {
  const width = expanded ? 240 : 80;
  return (
    <Drawer
      variant="permanent"
      sx={{
        width,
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
          px: 2,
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
            工作空间
          </Typography>
        )}
      </Box>
      <List
        component="nav"
        aria-label="主导航"
        sx={{
          px: 1.5,
          pt: 2,
          display: "flex",
          flexDirection: "column",
          gap: 1,
        }}
      >
        {navigation.map(({ id, label, Icon }) => {
          const active = page === id;
          return (
            <ListItemButton
              key={id}
              aria-label={label}
              aria-current={active ? "page" : undefined}
              selected={active}
              onClick={() => onNavigate(id)}
              sx={{
                minHeight: expanded ? 56 : 72,
              transition:"min-height var(--motion-layout) var(--motion-standard), border-radius var(--motion-layout) var(--motion-standard), background-color var(--motion-fast) var(--motion-standard)",
                borderRadius: expanded ? "28px" : "16px",
                px: expanded ? 2 : 0,
                py: expanded ? 1 : 1.5,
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
                <Icon size={24} strokeWidth={active ? 2.2 : 1.8} />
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
    </Drawer>
  );
}
export default function App() {
  return (
    <BrowserRouter>
      <Notifications>
        <Routes>
          <Route path="/experiments/obstacles" element={<Suspense fallback={null}><ObstacleExperiment/></Suspense>} />
          <Route path="/" element={<Navigate to="/projects" replace />} />
          <Route path="/resources" element={<ResourcePage/>}/>
          {["projects", "robots", "devices"].map((section) => (
            <Route
              key={section}
              path={"/" + section + "/:item?"}
              element={<Workbench />}
            />
          ))}
          <Route
            path="*"
            element={
              <Box sx={{ p: 4 }}>
                <Typography variant="h5">页面不存在</Typography>
                <Button href="/projects">返回项目</Button>
              </Box>
            }
          />
        </Routes>
      </Notifications>
    </BrowserRouter>
  );
}
function ResourcePage() {
  const [expanded,setExpanded]=useState(true);
  const navigate=useNavigate();
  return <ResourceCenter navigation={<WorkspaceNavigation page="resources" focused={false}
    expanded={expanded} onToggle={()=>setExpanded(v=>!v)} onNavigate={id=>navigate("/"+id)}/>}/>;
}
function Workbench() {
  const notify = useNotifications();
  const connectionState = useRef<boolean | null>(null),
    catalogFailure = useRef<string | null>(null);
  const navigate = useNavigate(),
    location = useLocation(),
    { item } = useParams();
  const page = location.pathname.split("/")[1] as Page,
    selected = item ?? null;
  const changeRoute=(path:string)=>{
    if(path===location.pathname)return;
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
  const projectSwitch=useRef(false);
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
    if (loading.current) return;
    loading.current = true;
    try {
      const data = await request<Status>("status");
      if (mounted.current) {
        setStatus(data);
        setConnected(true);
        if (connectionState.current === false)
          notify("运行服务已重新连接", "success");
        connectionState.current = true;
      }
    } catch (e) {
      if (mounted.current) {
        setConnected(false);
        if (connectionState.current !== false)
          notify("连接已中断，请检查运行服务。", "warning");
        connectionState.current = false;
      }
    } finally {
      loading.current = false;
    }
  }, [notify]);
  const refreshCatalog = useCallback(async () => {
    try {
      const [data, project] = await Promise.all([
        request<Catalog>("catalog"),
        request<Workspace>("project"),
      ]);
      if (mounted.current) {
        setCatalog(data);
        setWorkspace(project);
        try{const directory=await request<{projects:{id:string}[]}>("directory");if(mounted.current)setProjects(directory.projects);}catch{setProjects([{id:project.id}]);}
        catalogFailure.current = null;
      }
    } catch (e) {
      if (mounted.current) {
        const message = e instanceof Error ? e.message : String(e);
        if (catalogFailure.current !== message)
          notify("内容目录加载失败：" + message, "error");
        catalogFailure.current = message;
      }
    }
  }, [notify]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    void refreshCatalog();
    const timer = setInterval(() => {
      if (!document.hidden && !operationLock.current) void refresh();
    }, 2000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [refresh, refreshCatalog]);
  async function operate(path: string, label: string) {
    if (operationLock.current || !connected) return;
    operationLock.current = true;
    setBusy(true);

    try {
      let op = await request<Operation>(path, "POST");
      while (op.state === "queued" || op.state === "running") {
        if (!mounted.current) return;

        await new Promise((r) => setTimeout(r, 500));
        if (!mounted.current) return;
        op = await request<Operation>(
          "operations/" + encodeURIComponent(op.id),
        );
      }
      if (op.state !== "completed") throw Error(op.message || "操作失败");
      notify(label + "：完成", "success");
    } catch (e) {
      if (mounted.current)
        notify(
          label + "：" + (e instanceof Error ? e.message : String(e)),
          "error",
        );
    } finally {
      operationLock.current = false;
      if (mounted.current) {
        setBusy(false);
        void refresh();
      }
    }
  }
  async function selectProject(id:string){
    if(projectSwitch.current||operationLock.current)return;
    projectSwitch.current=true;operationLock.current=true;setBusy(true);
    try{
      await request("projects/"+encodeURIComponent(id)+"/load","POST");
      await Promise.all([refresh(),refreshCatalog()]);
      setSelected(id);
    }catch(e){notify(e instanceof Error?e.message:'项目加载失败','error');setSelected(null);}
    finally{projectSwitch.current=false;operationLock.current=false;setBusy(false);}
  }
  useEffect(()=>{
    if(page==='projects'&&selected&&workspace&&selected!==workspace.id&&projects.some(p=>p.id===selected))void selectProject(selected);
  },[page,selected,workspace?.id,projects]);
  const scene = status?.scene,
    title = navigation.find((n) => n.id === page)!.label,
    disabled = busy || !connected;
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
  if (page === "projects" && scene)
    return <ProjectWorkspace key={workspace?.id} scene={scene} catalog={catalog} disabled={disabled} operate={operate}
      projects={projects} onSelectProject={selectProject} connected={connected} selected={!!selected&&selected===workspace?.id} projectId={workspace?.id||scene.id} sceneCount={workspace?.scenes.length||1}
      available={!!workspace&&!!catalog} onOpen={()=>setSelected(workspace?.id||scene.id)} onBack={()=>setSelected(null)}
      onRefresh={()=>{void refresh();void refreshCatalog();}} navigation={navigationPanel} expanded={navigationExpanded} busy={busy}
      runtimePanel={id=><SceneRobotPanel robot={scene.robots.find(r=>r.instance_id===id)!} disabled={disabled} operate={operate}/>}/>;
  if (page === "robots" && catalog)
    return <RobotWorkspace robots={catalog.robots} models={models} selected={selected}
      onOpen={id=>setSelected(id)} onBack={()=>setSelected(null)} category={robotCategory}
      onCategoryChange={setRobotCategory} onRefresh={()=>{void refresh();void refreshCatalog();}}
      navigation={navigationPanel} expanded={navigationExpanded} connected={connected} busy={busy}/>;
  if (page === "devices")
    return <DeviceWorkspace models={models} selected={selected} onSelect={setSelected}
      onModelsChanged={models=>setCatalog(current=>current?{...current,device_models:models}:current)}
      navigation={navigationPanel} expanded={navigationExpanded} connected={connected}/>;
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
                等待运行服务
              </Typography>
              <Typography variant="body2">
                服务连接后，将显示当前场景及机器人状态。
              </Typography>
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {label}
      </Typography>
      <Typography variant="h6">{value}</Typography>
    </Box>
  );
}
function SceneRobotPanel({
  robot: r,
  disabled,
  operate,
}: {
  robot: Robot;
  disabled: boolean;
  operate: (path: string, label: string) => Promise<void>;
}) {
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack
          direction="row"
          sx={{ justifyContent: "space-between", alignItems: "center" }}
        >
          <Box>
            <Typography variant="overline" color="text.secondary">
              {r.definition_id}
            </Typography>
            <Typography variant="h5" component="h2">
              {r.instance_id}
            </Typography>
          </Box>
          <Avatar
            sx={{ bgcolor: "primary.light", color: "primary.contrastText" }}
          >
            <Bot size={23} />
          </Avatar>
        </Stack>
        <Box className="metrics">
          <Metric
            label="环境"
            value={r.environment_running ? "运行中" : "未运行"}
          />
          <Metric label="设备" value={r.devices_ready ? "就绪" : "未就绪"} />
          <Metric label="状态" value={phase[r.phase] || r.phase} />
        </Box>
        {r.failure && (
          <Typography color="error" variant="body2">
            {r.failure}
          </Typography>
        )}
        <TableContainer>
          <Table>
            <TableHead>
              <TableRow>
                <TableCell>程序</TableCell>
                <TableCell>状态</TableCell>
                <TableCell>重启次数</TableCell>
                <TableCell>操作</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {r.programs.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    {p.id}
                    {p.error && (
                      <Typography variant="caption" component="p" color="error">
                        {p.error}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>{phase[p.phase] || p.phase}</TableCell>
                  <TableCell>{p.restart_count}</TableCell>
                  <TableCell>
                    <Stack direction="row" spacing={0.5}>
                      {(["start", "stop", "restart"] as const).map(
                        (action, i) => (
                          <Button
                            size="small"
                            key={action}
                            disabled={disabled}
                            aria-label={`${r.instance_id} 的 ${p.id} 程序 ${["启动", "停止", "重启"][i]}`}
                            onClick={() =>
                              void operate(
                                `robots/${encodeURIComponent(r.instance_id)}/programs/${encodeURIComponent(p.id)}/${action}`,
                                `${r.instance_id} 的 ${p.id} 程序 ${["启动", "停止", "重启"][i]}`,
                              )
                            }
                          >
                            {["启动", "停止", "重启"][i]}
                          </Button>
                        ),
                      )}
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {r.isolation && (
          <Typography
            variant="caption"
            color="text.secondary"
            component="p"
            sx={{ mt: 2 }}
          >
            CAN：{r.isolation.can_buses.join("、") || "无"} · 串口：
            {r.isolation.serial_ports.join("、") || "无"}
          </Typography>
        )}
      </CardContent>
    </Card>
  );
}

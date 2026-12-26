import { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Drawer, IconButton, LinearProgress, List, ListItemButton,
  Stack, Tooltip, Typography, useMediaQuery
} from "@mui/material";
import {
  Activity, Cloud, CircleCheck, CloudOff, History, Menu, PackageOpen, RefreshCw, TriangleAlert, Braces, Star
} from "lucide-react";
import { useLibrary } from "./catalog";
import { Packages } from "./Packages";
import { Versions, ServiceStatus } from "./Service";
import { APIExplorer } from "./API";

const navigation = [
  { id: "packages", label: "资源包", title: "资源包下载中心", Icon: PackageOpen },
  { id: "favorites", label: "我的收藏", title: "我的收藏", Icon: Star },
  { id: "versions", label: "版本记录", title: "版本记录", Icon: History },
  { id: "status", label: "运行状态", title: "运行状态", Icon: Activity },
  { id: "api", label: "API 接入", title: "API 接入", Icon: Braces },
];

function Navigation({ page, mobile, open, toggle }: {
  page: string; mobile: boolean; open: boolean; toggle: () => void;
}) {
  const expanded = mobile || open;
  const width = expanded ? 240 : 80;
  const transition = "width var(--motion-layout) var(--motion-standard)";
  const hint = expanded ? "收起导航" : "展开导航";
  return <Drawer variant={mobile ? "temporary" : "permanent"} open={open} onClose={toggle}
    sx={{ width: mobile ? 0 : width, transition, flexShrink: 0,
      "& .MuiDrawer-paper": { width, transition, boxSizing: "border-box", bgcolor: "#f7f2fa",
        border: 0, overflowX: "hidden" } }}>
    <Box sx={{ height: 64, flexShrink: 0, display: "flex", alignItems: "center", px: 2, gap: 1.5 }}>
      <Tooltip title={hint} placement="right">
        <IconButton aria-label={hint} aria-expanded={open} onClick={toggle}
          sx={{ width: 48, height: 48, color: "text.secondary", flexShrink: 0 }}><Menu /></IconButton>
      </Tooltip>
      {expanded && <Typography variant="subtitle2" sx={{ fontWeight: 600, whiteSpace: "nowrap" }}>
        资源服务
      </Typography>}
    </Box>
    <List component="nav" aria-label="主导航"
      sx={{ px: 1.5, pt: 2, display: "flex", flexDirection: "column", gap: 1 }}>
      {navigation.map(({ id, label, Icon }) => {
        const active = page === id;
        return <ListItemButton key={id} component="a" href={"#" + id} aria-label={label}
          aria-current={active ? "page" : undefined} selected={active}
          onClick={mobile ? toggle : undefined}
          sx={{
            minHeight: expanded ? 56 : 72, borderRadius: expanded ? "28px" : "16px",
            px: expanded ? 2 : 0, py: expanded ? 1 : 1.5,
            flexDirection: expanded ? "row" : "column",
            justifyContent: expanded ? "flex-start" : "center",
            gap: expanded ? 1.5 : 0.5, color: active ? "#1d192b" : "#49454f",
            transition: "min-height var(--motion-layout) var(--motion-standard), border-radius var(--motion-layout) var(--motion-standard), background-color var(--motion-fast) var(--motion-standard)",
            "&.Mui-selected": { bgcolor: expanded ? "#e8def8" : "transparent" },
            "&:hover": { bgcolor: "rgba(29,27,32,.08)" },
            "&.Mui-selected:hover": { bgcolor: expanded ? "#e0d6ef" : "rgba(29,27,32,.08)" }
          }}>
          <Box sx={{ width: expanded ? 24 : 56, height: 32, flexShrink: 0, display: "grid",
            placeItems: "center", borderRadius: "16px", bgcolor: !expanded && active ? "#e8def8" : "transparent" }}>
            <Icon size={24} strokeWidth={active ? 2.2 : 1.8} />
          </Box>
          <Typography component="span" sx={{ fontSize: expanded ? 14 : 12,
            lineHeight: expanded ? "20px" : "16px", fontWeight: active ? 600 : 500,
            letterSpacing: ".1px", whiteSpace: "nowrap" }}>{label}</Typography>
        </ListItemButton>;
      })}
    </List>
  </Drawer>;
}

const health = {
  ready: { label: "服务在线", Icon: CircleCheck, color: "success.main" },
  empty: { label: "等待发布", Icon: Cloud, color: "warning.main" },
  degraded: { label: "资源异常", Icon: TriangleAlert, color: "warning.main" },
  offline: { label: "连接中断", Icon: CloudOff, color: "error.main" },
  pending: { label: "正在连接", Icon: Cloud, color: "text.secondary" }
};

export function App() {
  const [hash, setHash] = useState(location.hash);
  const main = useRef<HTMLElement>(null);
  const mobile = useMediaQuery("(max-width: 739px)");
  const wide = useMediaQuery("(min-width: 1080px)");
  const [expanded, setExpanded] = useState<boolean>();
  const [drawer, setDrawer] = useState(false);
  const toggle = () => mobile ? setDrawer(value => !value) : setExpanded(value => !(value ?? wide));
  const page = navigation.find(n => n.id === hash.slice(1).split("/")[0]) ?? navigation[0];
  const requested = hash.startsWith("#packages/") ? hash.slice(10) : "";
  const { data, offline, refreshing, reload } = useLibrary(requested);
  const connection = health[offline ? "offline" : data?.status.state ?? "pending"];

  useEffect(() => {
    const change = () => { setHash(location.hash); setDrawer(false); };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    main.current?.scrollTo(0, 0);
    document.title = page.title + " · 资源服务";
  }, [page, requested]);

  return <Box sx={{ display: "flex", height: "100dvh", bgcolor: "#fffbfe" }}>
    <Navigation page={page.id} mobile={mobile} open={mobile ? drawer : expanded ?? wide} toggle={toggle} />
    <Box component="main" ref={main} sx={{ flex: 1, minWidth: 0, overflowY: "auto" }}>
      <Stack component="header" direction="row" spacing={mobile ? 1 : 1.5}
        sx={{ alignItems: "center", px: mobile ? 1.5 : 3, height: 64 }}>
        {mobile ? <IconButton aria-label="展开导航" aria-expanded={drawer} onClick={toggle}><Menu /></IconButton>
          : <page.Icon />}
        <Typography variant="h6" component="h1" noWrap sx={{ flex: 1, fontSize: mobile ? 18 : 20 }}>
          {page.title}
        </Typography>
        {page.id !== "status" && <Tooltip title={connection.label + " · 查看运行状态"}>
          <IconButton href="#status" aria-label={connection.label + "，查看运行状态"} sx={{ color: connection.color }}>
            <connection.Icon size={20} />
          </IconButton>
        </Tooltip>}
        <Tooltip title="刷新">
          <IconButton aria-label="刷新" aria-busy={refreshing} onClick={reload}><RefreshCw size={20} /></IconButton>
        </Tooltip>
      </Stack>
      <Stack key={page.id + requested} spacing={3} className="motion-content"
        sx={{ maxWidth: 1080, mx: "auto", p: { xs: 2, md: 4 } }}>
        {offline && <Alert severity="error" action={<Button onClick={reload}>重试</Button>}>
          暂时无法连接资源服务，稍后将自动重试。
        </Alert>}
        {!data && !offline && <LinearProgress aria-label="正在加载资源" />}
        {data && <>
          {data.status.state === "degraded" && <Alert severity="warning">
            清单或资源异常，请检查服务日志并运行 verify。
          </Alert>}
          {data.status.disk.available < data.status.disk.reserve && <Alert severity="warning">
            存储卷的可用容量已低于预留空间，新发布可能失败。
          </Alert>}
          {page.id === "packages" || page.id === "favorites"
            ? <Packages snapshot={data.snapshot} current={data.status.current} requested={requested}
                favoritesOnly={page.id === "favorites"} />
            : page.id === "api" ? <APIExplorer snapshot={data.snapshot} />
            : page.id === "versions" ? <Versions status={data.status} />
              : <ServiceStatus status={data.status} state={connection.label} />}
        </>}
      </Stack>
    </Box>
  </Box>;
}

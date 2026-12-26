import { Box, Button, Chip, LinearProgress, Paper, Stack, Typography } from "@mui/material";
import { Archive, ArrowDownToLine, Database, HardDrive, History, Network, PackageOpen } from "lucide-react";
import { browseURL, count, date, size, type Status } from "./catalog";
import { Badge, CopyButton, Empty } from "./common";

export function Versions({ status }: { status: Status }) {
  return status.revisions.length === 0 ? <Empty>还没有发布记录</Empty> :
    <Stack spacing={1.5}>
      {status.revisions.map(revision => {
        const current = revision.id === status.current;
        return <Paper key={revision.id} elevation={0}
          sx={{ p: 2.5, bgcolor: current ? "#eee7fa" : "#f7f2fa", borderRadius: { xs: "24px", sm: 4 } }}>
          <Stack direction="row" useFlexGap sx={{ alignItems: "center", gap: 2, flexWrap: "wrap" }}>
            <Badge><History/></Badge>
            <Box sx={{ flex: 1, minWidth: 160 }}>
              <Stack direction="row" useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}>
                <Typography variant="h6" sx={{ fontSize: 17 }}>{date(revision.published)}</Typography>
                {current && <Chip label="当前版本" size="small" color="primary"/>}
              </Stack>
              <Typography variant="body2" color="text.secondary">
                {count(revision.packages)} 个资源包 · {revision.id.slice(0, 12)}
                <CopyButton value={revision.id} label="复制版本号"/>
              </Typography>
            </Box>
            <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: "wrap", ml: "auto" }}>
              <Button href={browseURL(revision.id)} download>下载清单</Button>
              <Button variant="outlined" startIcon={<PackageOpen size={18}/>}
                href={current ? "#packages" : "#packages/" + revision.id}>浏览资源</Button>
            </Stack>
          </Stack>
        </Paper>;
      })}
    </Stack>;
}

export function ServiceStatus({ status, state }: { status: Status; state: string }) {
  const { disk } = status;
  const used = Math.max(0, disk.total - disk.available);
  const rows = [
    { icon: Database, label: "资源占用", value: size(status.bytes), detail: count(status.objects) + " 个去重文件" },
    { icon: Archive, label: "版本记录", value: count(status.revisions.length), detail: count(status.unavailable) + " 个文件不可用" },
    { icon: Network, label: "正在传输", value: count(status.active), detail: "最多 " + count(status.limit) + " 路并发" },
    { icon: ArrowDownToLine, label: "本次运行已发送", value: size(status.sent), detail: count(status.downloads) + " 次传输" },
  ];
  return <>
    <Paper elevation={0} sx={{ p: 3, bgcolor: "#eee7fa", borderRadius: "32px" }}>
      <Stack direction="row" sx={{ gap: 2, alignItems: "center" }}>
        <Badge><HardDrive/></Badge>
        <Box>
          <Typography variant="h5" component="h2">{state}</Typography>
          <Typography variant="body2" color="text.secondary">启动于 {date(status.started)}</Typography>
        </Box>
      </Stack>
      <Typography variant="subtitle1" sx={{ mt: 3 }}>存储卷可用 {size(disk.available)}，共 {size(disk.total)}</Typography>
      <LinearProgress variant="determinate" aria-label="存储卷使用率" value={disk.total ? used * 100 / disk.total : 0}
        color={disk.available < disk.reserve ? "warning" : "primary"} sx={{ mt: 1, height: 10, borderRadius: 2 }}/>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>发布时预留 {size(disk.reserve)}</Typography>
    </Paper>
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
      {rows.map(({ icon: Icon, label, value, detail }) => <Paper key={label} elevation={0}
        sx={{ display: "flex", alignItems: "center", gap: 2, p: 2.5, bgcolor: "#f7f2fa", borderRadius: "28px" }}>
        <Badge><Icon/></Badge>
        <Box>
          <Typography variant="body2" color="text.secondary">{label}</Typography>
          <Typography variant="h6">{value}</Typography>
          <Typography variant="body2" color="text.secondary">{detail}</Typography>
        </Box>
      </Paper>)}
    </Box>
  </>;
}

import {useState} from 'react';
import {Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Stack, Tooltip, Typography} from '@mui/material';
import {Check, Copy, Monitor, RefreshCw} from 'lucide-react';

export default function DesktopSetup({open, close, retry, checking}: {
  open: boolean; close: () => void; retry: () => void; checking: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const command = './arena desktop install';
  return <Dialog open={open} onClose={close} maxWidth="xs" fullWidth aria-labelledby="desktop-title">
    <DialogTitle id="desktop-title" sx={{display:'flex', gap:1.5, alignItems:'center'}}>
      <Monitor size={22}/>连接本机 Webots
    </DialogTitle>
    <DialogContent>
      <Stack spacing={1.5}>
        <Typography variant="body2">请在当前电脑上允许浏览器访问本地网络。已安装本机服务时，可直接重试连接。</Typography>
        <Typography variant="body2" color="text.secondary">首次使用时，在已准备好 Webots 和仿真资源的 Linux 电脑上，进入 Arena 源码目录执行一次</Typography>
        <Stack direction="row" sx={{bgcolor:'action.hover', borderRadius:'8px', alignItems:'center', py:.5, px:1.5}}>
          <Box component="code" sx={{flex:1, userSelect:'all'}}>{command}</Box>
          <Tooltip title={copied ? '已复制' : '复制命令'}><IconButton size="small" aria-label="复制命令" onClick={async () => {
            try {await navigator.clipboard.writeText(command);setCopied(true);} catch {setCopied(false);}
          }}>{copied ? <Check size={17}/> : <Copy size={17}/>}</IconButton></Tooltip>
        </Stack>
        <Typography variant="body2" color="text.secondary">关闭网页后仿真会继续运行。可回到原项目停止，或在本机执行 <code>./arena desktop stop-webots</code>。</Typography>
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button onClick={close}>取消</Button>
      <Button variant="contained" disabled={checking} startIcon={<RefreshCw size={17}/>} onClick={retry}>
        {checking?'正在连接…':'重试连接'}
      </Button>
    </DialogActions>
  </Dialog>;
}

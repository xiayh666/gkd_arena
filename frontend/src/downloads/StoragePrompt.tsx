import {Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle} from '@mui/material';
import {useDownloads} from './DownloadGate';
import {useNotifications} from '../ui/notifications';
import {useTaskSlot} from '../ui/useTaskSlot';

export function StoragePrompt() {
  const library = useDownloads();
  const permission = useTaskSlot();
  const notify = useNotifications();
  const dismiss = () => library.dismissPersistence();
  function enable() {
    dismiss();
    void permission.start(library.persist, {
      success: granted => notify(granted ? '已开启持久存储' : '浏览器未授予持久存储权限', granted ? 'success' : 'info'),
      failure: () => notify('当前浏览器无法开启持久存储', 'warning'),
    });
  }
  return <Dialog open={library.offerPersistence} onClose={dismiss} aria-labelledby="storage-prompt-title" maxWidth="xs">
    <DialogTitle id="storage-prompt-title">开启持久存储？</DialogTitle>
    <DialogContent><DialogContentText>开启后，浏览器会保留已下载的模型和场景资源。跳过也可继续下载。</DialogContentText></DialogContent>
    <DialogActions>
      <Button onClick={dismiss}>本次跳过</Button>
      <Button variant="contained" onClick={enable}>开启持久存储</Button>
    </DialogActions>
  </Dialog>;
}

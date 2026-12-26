// All three editors share this layout. Include its theme in the authorized
// workspace stylesheet so opening a card does not wait on a second CSS preload.
import 'flexlayout-react/style/light.css';
import '../style.css';
import {useServices} from '../ui/Application';
import {useScoped} from '../ui/useScoped';
import {useQuery} from '../ui/useQuery';
import {openLibrary, restartIndex, watchRecovery} from '../downloads/access';
import { LaunchProgress } from './LaunchProgress';
import { Button, Stack, Typography } from '@mui/material';
import { RefreshCw, Unplug } from 'lucide-react';
import App from '../App';
import {DownloadService} from '../downloads/library';
import {offlineMessage} from '../downloads/peer';
import {useAccount} from './account';

export default function Workspace({ index }: { index?: string }) {
  const { user } = useAccount()!;
  const app = useServices();
  const library = app.read(DownloadService);
  const {status, error: failure, reload} = useQuery(
    JSON.stringify([user.id, user.access, index]), () => openLibrary(user, index),
  );
  const ready = status === 'success' || library.readyFor(user.id);
  const error = failure && (failure.name === 'Error' ? failure.message : offlineMessage);
  function reconnect() {
    app.access(restartIndex);
    reload();
  }
  useScoped(() => error ? watchRecovery(reload) : undefined, [error, reload]);
  // Account administration and sign-out stay available even when the
  // appliance's data channel is unreachable or its first index is pending.
  const loading = !ready && (error ? (
    <Stack
      role="status"
      sx={{
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        gap: 2,
        p: 3,
        minHeight: '75dvh',
      }}
    >
          <Unplug size={34} color="#6750a4" />
          <Typography variant="h6">暂时无法同步资源清单</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 380 }}>
            {error}
          </Typography>
          <Button variant="outlined" onClick={reconnect} startIcon={<RefreshCw size={16} />}>
            重试
          </Button>
    </Stack>
  ) : (
    <LaunchProgress embedded label="正在同步资源清单" action={
      <Button variant="outlined" sx={{borderRadius: '8px'}} onClick={reconnect} startIcon={<RefreshCw size={16} />}>重试</Button>
    } />
  ));
  return <App loading={loading} libraryError={ready && error ? error : undefined} />;
}

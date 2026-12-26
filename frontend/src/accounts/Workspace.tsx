// All three editors share this layout. Include its theme in the authorized
// workspace stylesheet so opening a card does not wait on a second CSS preload.
import 'flexlayout-react/style/light.css';
import '../style.css';
import { LaunchProgress } from './LaunchProgress';
import { useEffect, useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { RefreshCw, Unplug } from 'lucide-react';
import App from '../App';
import { downloads } from '../downloads/library';
import { cancelIndex, loadIndex } from '../downloads/browserIndex';
import { peer, offlineMessage } from '../downloads/peer';
import { canDownload, useAccount } from './account';

export default function Workspace({ index }: { index?: string }) {
  const { user } = useAccount()!;
  const [ready, setReady] = useState(!canDownload(user) || downloads.enabled);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  function reconnect() {
    cancelIndex();
    if (peer.snapshot() === 'connecting') peer.close();
    retry((n) => n + 1);
  }
  useEffect(() => {
    if (ready) return;
    let canceled = false;
    const open = async () => {
      if (!index) throw Error('资源清单暂不可用，请刷新页面');
      const packs = await loadIndex(user.id, index);
      if (canceled) return;
      if (!downloads.enabled) {
        downloads.configure(packs);
        void downloads.start(true, user.owner ? undefined : user.id);
      }
      setReady(true);
    };
    setError('');
    void open().catch((e) => {
      if (!canceled) setError(e instanceof Error && e.name === 'Error' ? e.message : offlineMessage);
    });
    return () => {
      canceled = true;
    };
  }, [user.id, user.owner, ready, index, attempt]);
  useEffect(() => {
    if (ready || !error) return;
    const resume = () => retry((n) => n + 1);
    const unsubscribe = peer.subscribe(() => {
      if (peer.snapshot() === 'connected') resume();
    });
    window.addEventListener('online', resume);
    return () => {
      window.removeEventListener('online', resume);
      unsubscribe();
    };
  }, [error, ready]);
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
  return <App loading={loading} />;
}

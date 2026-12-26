import {
  Component,
  lazy,
  StrictMode,
  Suspense,
  useMemo,
  type ReactNode,
} from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  CssBaseline,
  Stack,
  ThemeProvider,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { makeTheme } from './theme';
import {AccountContext, pageSession} from './accounts/account';
import {useSession} from './accounts/useSession';
import { LaunchProgress } from './accounts/LaunchProgress';
import { SignIn, Waiting } from './accounts/SignIn';
import {SiteApplication} from './ui/Application';
import {browserSite} from './accounts/browserSession';
const Workspace = lazy(() => import('./Workspace'));
const initial = pageSession();
const site = browserSite(initial);

function Unavailable() {
  return (
    <Stack sx={{ minHeight: '100dvh', alignItems: 'center', justifyContent: 'center', p: 3, gap: 2 }}>
      <AlertCircle size={36} color="#6750a4" />
      <Typography component="h1" variant="h6">
        暂时无法打开 Arena
      </Typography>
      <Typography variant="body2" color="text.secondary">
        请检查网络连接，或稍后重试。
      </Typography>
      <Button variant="outlined" startIcon={<RefreshCw size={18} />} onClick={() => location.reload()}>
        重新连接
      </Button>
    </Stack>
  );
}

class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <Unavailable /> : this.props.children;
  }
}

function Site() {
  const {session, failed, refresh, signOut} = useSession(initial);
  if (!session) return failed ? <Unavailable /> : <LaunchProgress done={1} total={2} label="正在检查登录状态" />;
  if (!session.user) return <SignIn onSuccess={refresh} />;
  return (
    <AccountContext.Provider value={{ user: session.user, pending: session.pending ?? 0, refresh, signOut }}>
      {session.user.access === 'pending' ? (
        <Waiting />
      ) : (
        <LoadBoundary>
          <Suspense fallback={<LaunchProgress done={2} label="正在加载工作空间" />}>
            <Workspace key={session.user.id} index={session.peer?.index} />
          </Suspense>
        </LoadBoundary>
      )}
    </AccountContext.Provider>
  );
}

function HostedArena() {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const theme = useMemo(() => makeTheme(reduced), [reduced]);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <LoadBoundary><SiteApplication layer={site}><Site /></SiteApplication></LoadBoundary>
    </ThemeProvider>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HostedArena />
  </StrictMode>,
);

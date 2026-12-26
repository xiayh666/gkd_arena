import {
  Component,
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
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
import {
  AccountContext,
  accountRequest,
  pageSession,
  announceSessionChange,
  tabId,
  type Session,
} from './accounts/account';
import { LaunchProgress } from './accounts/LaunchProgress';
import { SignIn, Waiting } from './accounts/SignIn';
import { peer } from './downloads/peer';
import { loadIndex } from './downloads/browserIndex';
import { prepareCovers, clearCovers } from './downloads/covers';

const Workspace = lazy(() => import('./accounts/Workspace'));

function prepare(value: Session, warm: boolean) {
  if (!value.user || value.user.access === 'pending' || !value.peer) return;
  peer.configure(value.user.id, value.peer);
  prepareCovers(value.user.id, value.peer);
  if (value.peer.index) void loadIndex(value.user.id, value.peer.index).catch(() => {});
  if (warm && value.user.access === 'workspace' && !['/users', '/resources'].includes(location.pathname))
    void peer.connect().catch(() => {});
}

const initial = pageSession();
if (initial) prepare(initial, true);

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
  const [session, setSession] = useState<Session | undefined>(initial);
  const [failed, setFailed] = useState(false);
  const current = useRef<Session | undefined>(initial);
  const sequence = useRef(0);
  const checking = useRef(false);
  const refresh = useCallback(async (received?: Session) => {
    const id = ++sequence.current;
    checking.current = true;
    try {
      const value = received ?? (await accountRequest<Session>('session'));
      if (id !== sequence.current) return;
      const previous = current.current;
      // Signing in and leaving the waiting screen need no document reload.
      // Neither public page has ever mounted a protected workspace.
      if (
        previous?.user &&
        (previous.user.id !== value.user?.id ||
          (previous.user.access !== 'pending' && previous.user.access !== value.user?.access))
      ) {
        // Discard all in-memory models, queued downloads, and project state
        // before another identity or a smaller set of permissions is used.
        peer.close();
        clearCovers();
        location.replace(
          value.user && !['/login', '/register'].includes(location.pathname)
            ? location.href
            : value.user
              ? '/'
              : '/login',
        );
        return;
      }
      if (
        previous &&
        previous.user?.id === value.user?.id &&
        previous.user?.revision === value.user?.revision &&
        previous.pending === value.pending &&
        previous.peer?.previews === value.peer?.previews &&
        previous.peer?.stun === value.peer?.stun &&
        previous.peer?.fallback === value.peer?.fallback &&
        previous.peer?.index === value.peer?.index
      )
        return;
      prepare(value, !previous?.user);
      current.current = value;
      setSession(value);
      setFailed(false);
    } catch (error) {
      if (!current.current && id === sequence.current) setFailed(true);
      throw error;
    } finally {
      if (id === sequence.current) checking.current = false;
    }
  }, []);
  const signOut = useCallback(async () => {
    await accountRequest('logout', { method: 'POST' });
    ++sequence.current;
    peer.close();
    clearCovers();
    announceSessionChange();
    location.replace('/login');
  }, []);
  useEffect(() => {
    const check = () => {
      if (!document.hidden && !checking.current) void refresh().catch(() => {});
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) check();
    };
    if (!current.current) void refresh().catch(() => {});
    const timer = setInterval(check, session?.user?.access === 'pending' ? 6000 : 15000);
    window.addEventListener('focus', check);
    // Allow the existing remote release handler to send before closing the peer.
    const suspend = () => queueMicrotask(() => peer.close());
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', restore);
    window.addEventListener('arena-session-refresh', check);
    document.addEventListener('visibilitychange', check);
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel('arena-account');
      channel.onmessage = (event) => {
        if (event.data?.source !== tabId) void refresh().catch(() => {});
      };
    } catch {
      /* Some browsers disallow channels. */
    }
    return () => {
      ++sequence.current;
      clearInterval(timer);
      channel?.close();
      window.removeEventListener('focus', check);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('arena-session-refresh', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, session?.user?.access]);
  if (!session) return failed ? <Unavailable /> : <LaunchProgress done={1} total={2} label="正在检查登录状态" />;
  if (!session.user) return <SignIn onSuccess={refresh} />;
  return (
    <AccountContext.Provider value={{ user: session.user, pending: session.pending ?? 0, refresh, signOut }}>
      {session.user.access === 'pending' ? (
        <Waiting />
      ) : (
        <LoadBoundary>
          <Suspense fallback={<LaunchProgress done={2} label="正在加载工作空间" />}>
            <Workspace index={session.peer?.index} />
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
      <Site />
    </ThemeProvider>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HostedArena />
  </StrictMode>,
);

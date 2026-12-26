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
  accountTask,
  pageSession,
  announceSessionChange,
  type Session,
} from './accounts/account';
import { LaunchProgress } from './accounts/LaunchProgress';
import { SignIn, Waiting } from './accounts/SignIn';
import * as Effect from 'effect/Effect';
import {clearSession, sessionWatch, transition, warmSession} from './accounts/session';
import {useTaskSlot} from './ui/useTaskSlot';

const Workspace = lazy(() => import('./accounts/Workspace'));
const initial = pageSession();
if (initial) warmSession(initial, true);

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
  const check = useTaskSlot();
  const refresh = useCallback(async (received?: Session) => {
    await check.start(received ? Effect.succeed(received) : accountTask<Session>('session'), {
      success(value) {
        const previous = current.current;
        switch (transition(previous, value)) {
          case 'replace':
            clearSession();
            location.replace(value.user
              ? (['/login', '/register'].includes(location.pathname) ? '/' : location.href)
              : '/login');
            return;
          case 'same': return;
          case 'admit':
            warmSession(value, !previous?.user);
            current.current = value;
            setSession(value);
            setFailed(false);
        }
      },
      failure(error) {
        if (!current.current) setFailed(true);
        throw error;
      },
    }, 'latest');
  }, [check]);
  const signOut = useCallback(async () => {
    await accountRequest('logout', {method:'POST'});
    check.cancel();
    clearSession();
    announceSessionChange();
    location.replace('/login');
  }, [check]);
  useEffect(() => {
    const invalidate = () => { void refresh().catch(() => {}); };
    if (!current.current) invalidate();
    return Effect.runCallback(Effect.scoped(sessionWatch(
      () => { if (!document.hidden && !check.busy) invalidate(); },
      invalidate, session?.user?.access === 'pending' ? 6000 : 15000,
    )));
  }, [refresh, check, session?.user?.access]);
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

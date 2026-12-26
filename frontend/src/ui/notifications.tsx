import {useCallback, type ReactNode} from 'react';
import {Alert, Snackbar} from '@mui/material';
import {Notices, type Severity} from '../core/notices';
import {usePlatform} from './Application';
import {useSnapshot} from './useService';

export function useNotifications() {
  const app = usePlatform();
  const notices = app.read(Notices);
  return useCallback((message: string, severity?: Severity) => {
    app.dispatch(notices.post(message, severity));
  }, [app, notices]);
}

export function Notifications({children}: {children: ReactNode}) {
  const app = usePlatform();
  const notices = app.read(Notices);
  const [current] = useSnapshot(app, notices.changes, []);
  const close = () => { if (current) app.dispatch(notices.dismiss(current.id)); };
  return (
    <>
      {children}
      <Snackbar
        key={current?.id}
        open={Boolean(current)}
        autoHideDuration={current?.severity === "error" ? 8000 : 5000}
        onClose={(_, reason) => {
          if (reason !== "clickaway") close();
        }}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        {current ? (
          <Alert
            variant="filled"
            severity={current.severity}
            onClose={close}
            closeText="关闭"
            sx={{ width: "100%" }}
          >
            {current.message}
          </Alert>
        ) : undefined}
      </Snackbar>
    </>
  );
}

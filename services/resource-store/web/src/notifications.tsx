import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Alert, Snackbar, type AlertColor } from "@mui/material";
type Notification = { id: number; message: string; severity: AlertColor };
const Context = createContext<(message: string, severity?: AlertColor) => void>(
  () => {},
);
export const useNotifications = () => useContext(Context);
export function Notifications({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Notification[]>([]),
    next = useRef(0);
  const notify = useCallback(
    (message: string, severity: AlertColor = "info") => {
      setQueue((items) =>
        items.some((n) => n.message === message)
          ? items
          : [...items, { id: ++next.current, message, severity }].slice(-8),
      );
    },
    [],
  );
  const current = queue[0];
  const close = () => setQueue((items) => items.slice(1));
  return (
    <Context.Provider value={notify}>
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
    </Context.Provider>
  );
}

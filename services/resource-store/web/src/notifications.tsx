import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { useCallback, type ReactNode } from "react";
import { Alert, Snackbar } from "@mui/material";
import { Notices, type Severity } from "./application/preferences";
import { useSnapshot, useStore } from "./useStore";

const queue = Stream.unwrap(Effect.map(Notices, notices => notices.changes));
export function useNotifications() {
  const store = useStore();
  return useCallback((message: string, severity?: Severity) =>
    store.dispatch(Effect.flatMap(Notices, notices => notices.post(message, severity))), [store]);
}

export function Notifications({ children }: { children: ReactNode }) {
  const store = useStore();
  const [current] = useSnapshot(queue, []);
  const close = () => {
    if (current) store.dispatch(Effect.flatMap(Notices, notices => notices.dismiss(current.id)));
  };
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

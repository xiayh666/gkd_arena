import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import createCache from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import { CssBaseline, ThemeProvider, useMediaQuery } from "@mui/material";
import { makeTheme } from "./theme";
import { Notifications } from "./notifications";
import { App } from "./App";
import { launchStore } from "./application/store";
import { browserPorts } from "./browser";
import { StoreProvider } from "./useStore";
import "./style.css";

const cache = createCache({
  key: "store",
  nonce: document.querySelector<HTMLMetaElement>('meta[name="store-style-nonce"]')?.content
});

function ThemedApp() {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const theme = useMemo(() => makeTheme(reduced), [reduced]);
  return <ThemeProvider theme={theme}>
    <CssBaseline />
    <Notifications><App /></Notifications>
  </ThemeProvider>;
}

const store = launchStore(browserPorts(), error => console.error("资源服务运行异常", error));
const root = createRoot(document.getElementById("root")!);
root.render(
  <StrictMode><StoreProvider value={store}>
    <CacheProvider value={cache}><ThemedApp /></CacheProvider>
  </StoreProvider></StrictMode>
);
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  root.unmount();
  void store.dispose();
});

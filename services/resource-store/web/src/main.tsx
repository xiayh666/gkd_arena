import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import createCache from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import { CssBaseline, ThemeProvider, useMediaQuery } from "@mui/material";
import { makeTheme } from "./theme";
import { Notifications } from "./notifications";
import { App } from "./App";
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

createRoot(document.getElementById("root")!).render(
  <StrictMode><CacheProvider value={cache}><ThemedApp /></CacheProvider></StrictMode>
);

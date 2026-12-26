import {downloads} from './downloads/library';
import React from "react";
import ReactDOM from "react-dom/client";
import { CssBaseline, ThemeProvider, useMediaQuery } from "@mui/material";
import App from "./App";
import {RealTeaching} from "./teaching/ArmTeaching";
import {makeTheme} from "./theme";
import "./style.css";
function ThemedApp(){
  const reduced=useMediaQuery('(prefers-reduced-motion: reduce)');
  const theme=React.useMemo(()=>makeTheme(reduced),[reduced]);
  return <ThemeProvider theme={theme}><CssBaseline/>{document.body.dataset.realArm ? <RealTeaching/> : <App/>}</ThemeProvider>;
}
// The standalone bench serves its own local assets and never opens the web library.
if (!document.body.dataset.realArm) void downloads.start(true);
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemedApp/>
  </React.StrictMode>,
);

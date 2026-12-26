import * as Layer from 'effect/Layer';
import {browserPlatform} from './accounts/browserSession';
import {desktopLayer, workspaceLayer} from './application/workspace';
import {LocalApplication} from './ui/Application';
import React from "react";
import ReactDOM from "react-dom/client";
import { CssBaseline, ThemeProvider, useMediaQuery } from "@mui/material";
import App from "./App";
import {RealTeaching} from "./teaching/ArmTeaching";
import {makeTheme} from "./theme";
import "./style.css";
const bench = !!document.body.dataset.realArm;
const desktop = Layer.provideMerge(bench ? workspaceLayer : desktopLayer, browserPlatform);
function ThemedApp(){
  const reduced=useMediaQuery('(prefers-reduced-motion: reduce)');
  const theme=React.useMemo(()=>makeTheme(reduced),[reduced]);
  return <ThemeProvider theme={theme}><CssBaseline/>{bench ? <RealTeaching/> : <App/>}</ThemeProvider>;
}
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LocalApplication layer={desktop}><ThemedApp/></LocalApplication>
  </React.StrictMode>,
);

import React from "react";
import ReactDOM from "react-dom/client";
import { createTheme, CssBaseline, ThemeProvider, useMediaQuery } from "@mui/material";
import App from "./App";
import {RealTeaching} from "./ArmTeaching";
import {materialMenuPaper,materialMenuList} from "./material-menu";
import "./style.css";
const makeTheme = (reduced: boolean) => createTheme({
  transitions: {
    easing: { easeInOut: "cubic-bezier(0.2, 0, 0, 1)", easeOut: "cubic-bezier(0.05, 0.7, 0.1, 1)", easeIn: "cubic-bezier(0.3, 0, 0.8, 0.15)", sharp: "cubic-bezier(0.2, 0, 0, 1)" },
    duration: reduced ? { shortest:0,shorter:0,short:0,standard:0,complex:0,enteringScreen:0,leavingScreen:0 } : { shortest:100,shorter:150,short:200,standard:300,complex:400,enteringScreen:250,leavingScreen:200 },
  },
  palette: {
    primary: { main: "#6750a4", light: "#eaddff", contrastText: "#ffffff" },
    background: { default: "#fffbff", paper: "#fffbff" },
    text: { primary: "#1d1b20", secondary: "#625b71" },
    divider: "#e4e0eb",
  },
  shape: { borderRadius: 16 },
  typography: {
    fontFamily: 'Roboto, "Noto Sans SC", system-ui, sans-serif',
    button: { textTransform: "none", fontWeight: 600 },
  },
  components: {
    MuiMenu: {
      defaultProps: { slotProps: { paper: { elevation: 3 } } },
      styleOverrides: {
        paper: materialMenuPaper,
        list: materialMenuList,
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          minHeight: 48,
          "@media (min-width:600px)": { minHeight: 48 },
          paddingInline: 12,
          gap: 12,
          fontSize: 14,
          lineHeight: "20px",
          fontWeight: 400,
          "& .MuiListItemIcon-root": { minWidth: 24, color: "inherit" },
          "& .MuiListItemText-primary": { fontSize: 14, lineHeight: "20px" },
          "&:hover": { backgroundColor: "rgba(29, 27, 32, 0.08)" },
          "&.Mui-focusVisible": { backgroundColor: "rgba(29, 27, 32, 0.12)" },
          "&.Mui-disabled": { opacity: 0.38 },
        },
      },
    },
    MuiButton: {
      styleOverrides: { root: { borderRadius: 24, paddingInline: 20 } },
    },
    MuiCard: { styleOverrides: { root: { borderColor: "#e4e0eb" } } },
    MuiListItemButton: {
      styleOverrides: {
        root: {
          "&.Mui-selected": { backgroundColor: "#e8def8" },
          "&.Mui-selected:hover": { backgroundColor: "#e0d3f3" },
        },
      },
    },
  },
});
function ThemedApp(){
  const reduced=useMediaQuery('(prefers-reduced-motion: reduce)');
  const theme=React.useMemo(()=>makeTheme(reduced),[reduced]);
  return <ThemeProvider theme={theme}><CssBaseline/>{document.body.dataset.realArm ? <RealTeaching/> : <App/>}</ThemeProvider>;
}
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemedApp/>
  </React.StrictMode>,
);

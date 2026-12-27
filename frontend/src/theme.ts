import { createTheme } from '@mui/material';
import { materialMenuPaper, materialMenuList, materialMenuItem, menuColors } from './ui/material-menu';

export const makeTheme = (reduced: boolean) =>
  createTheme({
    transitions: {
      easing: {
        easeInOut: 'cubic-bezier(0.2, 0, 0, 1)',
        easeOut: 'cubic-bezier(0.05, 0.7, 0.1, 1)',
        easeIn: 'cubic-bezier(0.3, 0, 0.8, 0.15)',
        sharp: 'cubic-bezier(0.2, 0, 0, 1)',
      },
      duration: reduced
        ? { shortest: 0, shorter: 0, short: 0, standard: 0, complex: 0, enteringScreen: 0, leavingScreen: 0 }
        : {
            shortest: 100,
            shorter: 150,
            short: 200,
            standard: 300,
            complex: 400,
            enteringScreen: 250,
            leavingScreen: 200,
          },
    },
    palette: {
      primary: { main: menuColors.primary, light: '#eaddff', contrastText: '#ffffff' },
      background: { default: '#fffbff', paper: '#fffbff' },
      text: { primary: menuColors.onSurface, secondary: '#625b71' },
      divider: '#e4e0eb',
    },
    shape: { borderRadius: 16 },
    typography: {
      fontFamily: 'Roboto, "Noto Sans", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      button: { textTransform: 'none', fontWeight: 600 },
    },
    components: {
      MuiMenu: {
        defaultProps: { transitionDuration: reduced ? 0 : {enter:160, exit:110} },
        styleOverrides: {
          paper: materialMenuPaper,
          list: materialMenuList,
        },
      },
      MuiMenuItem: {
        styleOverrides: {root: materialMenuItem},
      },
      MuiButton: {
        styleOverrides: { root: { borderRadius: 24, paddingInline: 20 } },
      },
      MuiCard: { styleOverrides: { root: { borderColor: '#e4e0eb' } } },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            '&.Mui-selected': { backgroundColor: menuColors.secondaryContainer },
            '&.Mui-selected:hover': { backgroundColor: '#e0d3f3' },
          },
        },
      },
    },
  });

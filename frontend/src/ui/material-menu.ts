// Material 3 light scheme used by the workspace and its floating surfaces.
export const menuColors = {
  surfaceContainer: '#f3edf7',
  onSurface: '#1d1b20',
  onSurfaceVariant: '#49454f',
  outlineVariant: '#cac4d0',
  secondaryContainer: '#e8def8',
  onSecondaryContainer: '#1d192b',
  primary: '#6750a4',
} as const;

export const materialMenuPaper = {
  borderRadius: '12px',
  minWidth: 184,
  maxWidth: 'min(320px, calc(100vw - 32px))',
  backgroundColor: menuColors.surfaceContainer,
  backgroundImage: 'none',
  color: menuColors.onSurface,
  // Material elevation 2, with separate key and ambient shadows.
  boxShadow: '0 1px 2px rgba(0,0,0,.24), 0 2px 6px 2px rgba(0,0,0,.12)',
  '& .MuiDivider-root': {borderColor:menuColors.outlineVariant},
} as const;
export const materialMenuList = {
  paddingBlock: '5px',
  paddingInline: '4px',
  '& .MuiDivider-root, & .MuiMenuItem-root + .MuiDivider-root': {margin:'4px 10px'},
} as const;

export const materialMenuItem = {
  minHeight: 36,
  '@media (min-width:600px)': {minHeight:36},
  '@media (pointer:coarse)': {minHeight:44},
  paddingInline: 10,
  borderRadius: 8,
  gap: 12,
  fontSize: 14,
  lineHeight: '20px',
  fontWeight: 400,
  letterSpacing: '.1px',
  '& .MuiListItemIcon-root': {minWidth:18, color:menuColors.onSurfaceVariant},
  '& .MuiListItemIcon-root svg': {width:18, height:18},
  '& .MuiListItemText-primary': {fontSize:14, lineHeight:'20px', letterSpacing:'.1px'},
  '&:hover': {backgroundColor:'rgba(29,27,32,.08)'},
  '&.Mui-focusVisible': {backgroundColor:'rgba(29,27,32,.10)', outline:'2px solid ' + menuColors.primary, outlineOffset:-2},
  '&:active': {backgroundColor:'rgba(29,27,32,.12)'},
  '&.Mui-selected': {backgroundColor:menuColors.secondaryContainer, color:menuColors.onSecondaryContainer},
  '&.Mui-selected .MuiListItemIcon-root': {color:menuColors.primary},
  '&.Mui-selected:hover, &.Mui-selected.Mui-focusVisible': {backgroundColor:'#e0d3f3'},
  '&.Mui-disabled': {opacity:.38},
} as const;

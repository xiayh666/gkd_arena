/** Shared Material menu surfaces for modal menus and cascading Popper menus. */
export const materialMenuPaper = {
  borderRadius: '16px',
  minWidth: 224,
  maxWidth: 280,
  backgroundColor: '#f3edf7',
  backgroundImage: 'none',
  boxShadow: '0 8px 24px rgba(29,27,32,.22), 0 2px 6px rgba(29,27,32,.14)',
  border: '1px solid rgba(103,80,164,.16)',
} as const;
export const materialMenuList = {
  paddingBlock: 8,
  '& .MuiDivider-root': {marginBlock: 8},
} as const;

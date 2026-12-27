import type {CSSProperties, KeyboardEvent} from 'react';
import {ListItemIcon, MenuItem, Typography, useMediaQuery} from '@mui/material';
import {ChevronLeft} from 'lucide-react';
import {menuColors} from './material-menu';

export function useCompactMenu() {
  return useMediaQuery('(max-width: 899px), (pointer: coarse)');
}

// The parent and every child use the same top-left corner, even when their
// heights differ at the bottom of the screen. Leave room for five touch rows.
export function menuPageStyle({left, top}: {left: number; top: number}, width = 280): CSSProperties {
  const span = 'min(' + width + 'px, 100vw - 32px)';
  const start = 'clamp(16px, ' + top + 'px, 100dvh - 256px)';
  return {
    width:span, left:'clamp(16px, ' + left + 'px, 100vw - 16px - ' + span + ')',
    top:start, maxHeight:'calc(100dvh - 16px - ' + start + ')',
  };
}

export function MenuBack({title, onBack}: {title: string; onBack: () => void}) {
  return <MenuItem data-menu-back aria-label="返回" aria-description={title} onClick={onBack}
    sx={{position:'sticky', top:0, zIndex:1, mb:.5, color:'primary.main', bgcolor:menuColors.surfaceContainer,
      '&:hover, &.Mui-focusVisible':{bgcolor:menuColors.secondaryContainer}}}>
    <ListItemIcon sx={{color:'inherit'}}><ChevronLeft size={18}/></ListItemIcon>
    返回
    <Typography variant="body2" color="text.secondary" noWrap sx={{ml:'auto'}}>{title}</Typography>
  </MenuItem>;
}

export function backOnKey(event: KeyboardEvent, back: () => void) {
  if (event.nativeEvent.isComposing || (event.key !== 'ArrowLeft' && event.key !== 'Escape')) return;
  event.preventDefault();
  event.stopPropagation();
  back();
}

export function focusMenuPage(list: HTMLElement, restoreId?: string) {
  const rows = Array.from(list.querySelectorAll<HTMLElement>(
    '[role="menuitem"]:not([aria-disabled="true"]):not([data-menu-back])',
  ));
  const target = rows.find(row => row.dataset.entryId === restoreId) ?? rows[0]
    ?? list.querySelector<HTMLElement>('[data-menu-back]') ?? list;
  target.focus();
}

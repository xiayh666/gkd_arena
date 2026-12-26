import {IconButton, Tooltip, SvgIcon} from '@mui/material';
import {Ellipsis} from 'lucide-react';
import type {MouseEvent} from 'react';

export function DropDownIcon({open}: {open: boolean}) {
  return <SvgIcon aria-hidden sx={{fontSize:18}} viewBox="0 0 24 24">
    <path d={open ? 'M7 14.5l5-5 5 5z' : 'M7 9.5l5 5 5-5z'}/>
  </SvgIcon>;
}

/** Use the pointer for a context click and the button edge for a keyboard or touch trigger. */
export function menuPosition(event: MouseEvent) {
  if (event.type === 'contextmenu' && (event.clientX || event.clientY)) {
    return {left:event.clientX, top:event.clientY};
  }
  const {left, bottom} = event.currentTarget.getBoundingClientRect();
  return {left, top:bottom + 4};
}

export function CardMenuTrigger({label, target, onClick}: {label: string; target: string; onClick: (event: MouseEvent) => void}) {
  return <Tooltip describeChild title={label + ' ' + target}>
    <IconButton size="small" aria-label={label} aria-description={target} aria-haspopup="menu" onClick={onClick}
      sx={{position:'absolute', top:8, right:8, width:34, height:34, borderRadius:'8px', bgcolor:'background.paper',
        '@media (hover:hover)':{opacity:0, '.MuiCard-root:hover &, &:focus-visible, &:focus':{opacity:1}},
        '@media (pointer:coarse)':{width:44,height:44},
        '&:hover':{bgcolor:'action.selected'}}}>
      <Ellipsis size={18}/>
    </IconButton>
  </Tooltip>;
}

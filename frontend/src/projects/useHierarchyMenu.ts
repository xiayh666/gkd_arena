import {useEffect, useRef, type MouseEvent, type PointerEvent} from 'react';
import {menuPosition} from '../ui/menu-trigger';
import type {MenuPosition} from './EditorContextMenu';

type Request = MenuPosition & {target:string|null};
const rowKey = (target:EventTarget) => (target as HTMLElement).closest<HTMLElement>('[data-hierarchy-target]')?.dataset.hierarchyTarget ?? null;

// Some touch browsers never dispatch contextmenu on non-text content. A pan,
// second finger or native context menu must cancel the pending long press.
export function useHierarchyMenu(scope:string, open:(request:Request)=>void) {
  const press = useRef<{timer:number; x:number; y:number}>();
  const pendingClick = useRef(false);
  function cancel() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = undefined;
  }
  useEffect(() => cancel, [scope]);
  return {
    onContextMenu(event:MouseEvent) {
      cancel();
      event.preventDefault();
      event.stopPropagation();
      if (!pendingClick.current) open({...menuPosition(event), target:rowKey(event.target)});
    },
    onPointerDown(event:PointerEvent) {
      cancel();
      pendingClick.current = false;
      if (event.pointerType !== 'touch' || !event.isPrimary ||
          (event.target as HTMLElement).closest('input,textarea,[contenteditable="true"]')) return;
      const {clientX:x, clientY:y} = event;
      const target = rowKey(event.target);
      press.current = {x, y, timer:window.setTimeout(() => {
        press.current = undefined;
        pendingClick.current = true;
        open({left:x, top:y, target});
      }, 500)};
    },
    onPointerMove(event:PointerEvent) {
      const start = press.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel();
    },
    onPointerUp:cancel,
    onPointerCancel:cancel,
    onLostPointerCapture:cancel,
    onClickCapture(event:MouseEvent) {
      if (!pendingClick.current || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
      pendingClick.current = false;
    },
  };
}

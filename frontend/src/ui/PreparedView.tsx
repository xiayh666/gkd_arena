import {Suspense, type ReactNode, type Ref} from 'react';
import {Box, Button, LinearProgress} from '@mui/material';
import {ArrowLeft} from 'lucide-react';
import type {PreparedViewState} from './usePreparedView';

interface Props {
  view: PreparedViewState;
  label: string;
  children: ReactNode;
  stageRef?: Ref<HTMLDivElement>;
  className?: string;
  retained?: {left: number; top: number; width: number; height: number} | null;
  [attribute: `data-${string}`]: string | boolean | undefined;
}

export function CardProgress({label}: {label: string}) {
  return <LinearProgress aria-label={label}
    sx={{position:'absolute', top:0, left:0, right:0, zIndex:1, height:3, pointerEvents:'none'}}/>;
}

// Keep the real layout measurable while preparing. Showing the existing subtree
// preserves its WebGL context, loaded assets and any in-flight background work.
export function PreparedView({view, label, children, stageRef, className, retained, ...attributes}: Props) {
  const {visible, opening, preparation} = view;
  return <>
    {!opening && preparation && <Box sx={{width:'100%'}}>
      <LinearProgress aria-label={'正在加载' + label}/>
      <Button startIcon={<ArrowLeft size={16}/>} onClick={preparation.onDefer}
        sx={{m:1}}>返回{label}</Button>
    </Box>}
    <Box ref={stageRef} {...attributes} className={className} aria-hidden={!visible || undefined}
      {...(!visible && {inert:''})}
      sx={{display:'flex', flexDirection:'column', minHeight:0, flex:1, overflow:'hidden',
        ...(!visible && {
          position:'fixed', top:0, left:80, right:0, height:'100dvh',
          visibility:'hidden', opacity:0, pointerEvents:'none',
          ...(retained && {left:retained.left, top:retained.top, width:retained.width, height:retained.height, right:'auto'}),
        })}}>
      <Suspense fallback={null}>{children}</Suspense>
    </Box>
  </>;
}

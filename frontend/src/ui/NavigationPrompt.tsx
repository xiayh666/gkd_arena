import {useCallback, useId, useLayoutEffect, useRef, useState} from 'react';
import {Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle} from '@mui/material';
import {useBlocker, type BlockerFunction} from 'react-router-dom';
import {Navigation, type LeaveConfirmation} from '../application/navigation';
import {useServices} from './Application';
import {useCommand} from './useCommand';

// Keep the router's original transition. In particular, a browser Back must
// continue as a POP, and a confirmed deep link keeps its search and hash.
export default function NavigationPrompt() {
  const policy = useServices().read(Navigation);
  const request = useRef<LeaveConfirmation>();
  const blocker = useBlocker(useCallback<BlockerFunction>(({currentLocation, nextLocation}) => {
    const prompt = policy.blocked(currentLocation.pathname, nextLocation.pathname);
    if (prompt) request.current = prompt;
    return !!prompt;
  }, [policy]));
  useLayoutEffect(() => {
    // The confirmation captures a specific run, including its last frame.
    if (blocker.state !== 'blocked') request.current = undefined;
  }, [blocker.state]);
  if (blocker.state !== 'blocked' || !request.current) return null;
  // Browser history can replace the blocked destination while the dialog is
  // open. Its command and any error belong to that one transition.
  return <ConfirmationDialog key={blocker.location.key} prompt={request.current}
    proceed={blocker.proceed} reset={blocker.reset}/>;
}

function ConfirmationDialog({prompt, proceed, reset}: {
  prompt: LeaveConfirmation;
  proceed: () => void;
  reset: () => void;
}) {
  const id = useId();
  const {submit, busy} = useCommand();
  const [error, setError] = useState('');
  const cancel = () => {
    if (!busy) reset();
  };
  const confirm = () => {
    setError('');
    void submit(prompt.confirm, {
      success: proceed,
      failure: reason => setError(reason.message),
    });
  };
  return <Dialog open maxWidth="xs" fullWidth onClose={cancel} aria-labelledby={id} aria-describedby={id+'-description'}
    slotProps={{paper:{sx:{borderRadius:'20px'}}}}>
    <DialogTitle id={id}>{prompt.title}</DialogTitle>
    <DialogContent>
      <DialogContentText id={id+'-description'}>{prompt.message}</DialogContentText>
      {error && <Alert severity="error" sx={{mt:1.5}}>{error}</Alert>}
    </DialogContent>
    <DialogActions sx={{px:2,pb:2,gap:1}}>
      <Button autoFocus disabled={busy} onClick={cancel}>取消</Button>
      <Button variant="contained" disableElevation disabled={busy} onClick={confirm}>{prompt.confirmLabel}</Button>
    </DialogActions>
  </Dialog>;
}

import {useTaskSlot} from '../ui/useTaskSlot';
import {fromPromise} from '../core/tasks';
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  InputAdornment,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { ChevronUp, Eye, EyeOff, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import {
  accountLabel,
  accountTask,
  announceSessionChange,
  messageFor,
  passwordHint,
  passwordIssue,
  useAccount,
} from './account';
import { useNotifications } from '../ui/notifications';
import { peer } from '../downloads/peer';

export function PasswordField({
  label = '密码',
  current = false,
  value,
  onChange,
  error = '',
  hint = '',
  autoFocus = false,
  disabled = false,
}: {
  label?: string;
  current?: boolean;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const title = (visible ? '隐藏' : '显示') + label;
  return (
    <TextField
      fullWidth
      label={label}
      disabled={disabled}
      autoFocus={autoFocus}
      name={current ? 'current-password' : label === '确认密码' ? 'confirm-password' : 'new-password'}
      type={visible ? 'text' : 'password'}
      autoComplete={current ? 'current-password' : 'new-password'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      error={!!error}
      helperText={error || hint || undefined}
      slotProps={{
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <Tooltip title={title}>
                <IconButton
                  aria-label={title}
                  aria-pressed={visible}
                  edge="end"
                  size="small"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setVisible((v) => !v)}
                >
                  {visible ? <EyeOff size={18} /> : <Eye size={18} />}
                </IconButton>
              </Tooltip>
            </InputAdornment>
          ),
        },
      }}
    />
  );
}

export function PasswordDialog({ close }: { close: (changed: boolean) => void }) {
  const [current, setCurrent] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [checked, setChecked] = useState(false);
  const account = useAccount();
  const issue = passwordIssue(password) || (password === current ? '新密码应与当前密码不同' : '');
  const change = useTaskSlot();
  async function submit(event: FormEvent) {
    event.preventDefault();
    setChecked(true);
    setError('');
    if (!current || issue || password !== confirm || busy) return;
    setBusy(true);
    await change.start(accountTask('password', {method:'POST', body:{current, password}}), {
      success() {
        peer.close();
        announceSessionChange();
        close(true);
      },
      failure(error) { setError(messageFor(error)); setBusy(false); },
    });
  }
  return (
    <Dialog
      open
      fullWidth
      maxWidth="xs"
      aria-labelledby="change-password"
      onClose={() => !busy && close(false)}
      slotProps={{
        paper: { sx: { borderRadius: '12px', '& button,& .MuiOutlinedInput-root': { borderRadius: '8px' } } },
      }}
    >
      <Box component="form" autoComplete="on" noValidate onSubmit={submit}>
        <input type="hidden" name="username" autoComplete="username" value={account?.user.username ?? ''} />
        <DialogTitle id="change-password">修改密码</DialogTitle>
        <DialogContent>
          <Stack spacing={2.25} sx={{ pt: 0.5 }}>
            <Typography color="text.secondary" variant="body2">
              保存后，其他设备需要重新登录。
            </Typography>
            {error && <Alert severity="error">{error}</Alert>}
            <PasswordField
              label="当前密码"
              current
              autoFocus
              value={current}
              onChange={setCurrent}
              error={checked && !current ? '请填写当前密码' : ''}
            />
            <PasswordField
              label="新密码"
              value={password}
              onChange={setPassword}
              error={checked ? issue : ''}
              hint={passwordHint}
            />
            <PasswordField
              label="确认密码"
              value={confirm}
              onChange={setConfirm}
              error={checked && password !== confirm ? '两次密码输入不一致' : ''}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button disabled={busy} onClick={() => close(false)}>
            取消
          </Button>
          <Button type="submit" variant="contained" disableElevation disabled={busy}>
            {busy ? '保存中…' : '保存密码'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

export function AccountMenu({ expanded = true }: { expanded?: boolean }) {
  const account = useAccount();
  const notify = useNotifications();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [changing, setChanging] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const logout = useTaskSlot();
  if (!account) return null;
  const { user, signOut } = account;
  const label = '账号菜单，' + user.username;
  const avatar = (
    <Avatar
      sx={{
        width: 32,
        height: 32,
        fontSize: 15,
        bgcolor: 'primary.light',
        color: 'primary.dark',
        fontWeight: 600,
      }}
    >
      {user.username.slice(0, 1).toUpperCase()}
    </Avatar>
  );
  return (
    <>
      <Tooltip title={expanded ? '' : label} placement="right">
        <Button
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          disabled={leaving}
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{
            width: '100%',
            px: expanded ? 1.25 : 0,
            minWidth: 0,
            py: 1,
            borderRadius: '10px',
            gap: 1.25,
            justifyContent: expanded ? 'flex-start' : 'center',
            color: 'text.primary',
          }}
        >
          {avatar}
          {expanded && (
            <>
              <Box sx={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <Typography component="div" variant="body2" noWrap sx={{ fontWeight: 600 }}>
                  {user.username}
                </Typography>
                <Typography component="div" variant="caption" color="text.secondary">
                  {accountLabel(user)}
                </Typography>
              </Box>
              <ChevronUp size={16} />
            </>
          )}
        </Button>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { borderRadius: '12px', minWidth: 218 } } }}
      >
        <Box sx={{ px: 2, py: 1.5, maxWidth: 255 }}>
          <Typography sx={{ overflowWrap: 'anywhere' }} variant="subtitle2">
            {user.username}
          </Typography>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75, color: 'text.secondary', mt: 0.5 }}>
            <ShieldCheck size={16} />
            <Typography variant="body2">{accountLabel(user)}</Typography>
          </Stack>
        </Box>
        <Divider />
        <MenuItem
          onClick={() => {
            setAnchor(null);
            setChanging(true);
          }}
        >
          <ListItemIcon>
            <KeyRound size={19} />
          </ListItemIcon>
          <ListItemText>修改密码</ListItemText>
        </MenuItem>
        <MenuItem
          onClick={() => {
            setAnchor(null);
            setLeaving(true);
            void logout.start(fromPromise(async () => signOut()), {
              failure(error) {
                notify(messageFor(error), 'error');
                setLeaving(false);
              },
            });
          }}
        >
          <ListItemIcon>
            <LogOut size={19} />
          </ListItemIcon>
          <ListItemText>退出登录</ListItemText>
        </MenuItem>
      </Menu>
      {changing && (
        <PasswordDialog
          close={(changed) => {
            setChanging(false);
            if (changed) notify('密码已更新，其他设备已退出登录', 'success');
          }}
        />
      )}
    </>
  );
}

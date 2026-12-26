import * as Effect from 'effect/Effect';
import {fromPromise} from '../core/tasks';
import {useTaskSlot} from '../ui/useTaskSlot';
import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Box, Button, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { ArrowRight, Clock3, KeyRound, Layers, LogIn, LogOut, RefreshCw, UserRoundPlus } from 'lucide-react';
import {
  accountTask,
  type Session,
  announceSessionChange,
  messageFor,
  passwordHint,
  passwordIssue,
  useAccount,
  validName,
} from './account';
import { PasswordDialog, PasswordField } from './AccountMenu';
import { ArmGraphic } from './ArmGraphic';

function Brand() {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5 }}>
      <Box
        sx={{
          width: 42,
          height: 42,
          bgcolor: 'primary.main',
          color: 'white',
          borderRadius: '12px',
          display: 'grid',
          placeItems: 'center',
        }}
      >
        <Layers size={26} strokeWidth={1.9} />
      </Box>
      <Typography variant="h5" sx={{ fontSize: 23, fontWeight: 650, letterSpacing: '-.6px' }}>
        GKD Arena
      </Typography>
    </Stack>
  );
}

function AccessPanel({ children }: { children: React.ReactNode }) {
  return (
    <Box
      component="main"
      sx={{
        minHeight: '100dvh',
        display: 'grid',
        placeItems: 'center',
        p: { xs: 1.5, sm: 3, md: 5 },
        background: 'linear-gradient(135deg,#f8f5fb,#f4eff9 55%,#f8f6fc)',
      }}
    >
      <Paper
        elevation={0}
        sx={{
          width: '100%',
          maxWidth: { xs: 470, md: 968 },
          minHeight: { md: 608 },
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: '46% 54%' },
          borderRadius: '16px',
          overflow: 'hidden',
          border: '1px solid #e4deed',
          boxShadow: '0 12px 40px #35224e0b',
          background: '#fffbff',
        }}
      >
        <Box
          aria-hidden="true"
          sx={{
            display: { xs: 'none', md: 'flex' },
            flexDirection: 'column',
            p: 4,
            position: 'relative',
            overflow: 'hidden',
            background: 'linear-gradient(147deg,#f1ebfd 0%, #e8def8 70%, #e3d7f5 100%)',
          }}
        >
          <Brand />
          <Typography variant="body1" sx={{ mt: 1.75, ml: '54px', color: '#62537c', letterSpacing: '.06em' }}>
            机器人仿真平台
          </Typography>
          <Box sx={{ mx: -2.5, my: 'auto', pt: 3 }}>
            <ArmGraphic />
          </Box>
        </Box>
        <Stack
          sx={{
            px: { xs: 3, sm: 5, md: 6.5 },
            py: { xs: 3.5, sm: 5 },
            justifyContent: 'center',
            minWidth: 0,
            '& .MuiButton-root,& .MuiAlert-root': { borderRadius: '8px' },
            '& .MuiFormHelperText-root': { ml: 0.25 },
            '& .MuiOutlinedInput-root': { borderRadius: '8px', backgroundColor: 'white' },
          }}
        >
          <Box sx={{ display: { md: 'none' }, mb: 4 }}>
            <Brand />
          </Box>
          {children}
        </Stack>
      </Paper>
    </Box>
  );
}

export function SignIn({ onSuccess }: { onSuccess: (session?: Session) => Promise<void> }) {
  const [register, setRegister] = useState(location.pathname === '/register');
  const [name, setName] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [checked, setChecked] = useState(false);
  const nameProblem = !name.trim()
    ? '请输入用户名'
    : !validName.test(name.trim())
      ? '请输入 2 至 32 个字符，以汉字、字母或数字开头'
      : '';
  const passwordProblem = register ? passwordIssue(password) : !password ? '请输入密码' : '';
  function switchForm(next: boolean) {
    if (next === register) return;
    setRegister(next);
    setError('');
    setChecked(false);
    setPassword('');
    setConfirm('');
    if (['/', '/login', '/register'].includes(location.pathname))
      history.replaceState(null, '', next ? '/register' : '/login');
  }
  const login = useTaskSlot();
  async function submit(event: FormEvent) {
    event.preventDefault();
    setChecked(true);
    setError('');
    if (busy || nameProblem || passwordProblem || (register && password !== confirm)) return;
    setBusy(true);
    const submit = accountTask<Session | undefined>(register ? 'register' : 'login', {
      method: 'POST', body: {username: name.trim(), password},
    });
    await login.start(Effect.flatMap(submit, session =>
      // Admitting the session unmounts this form. Finish the cross-tab
      // notification once the owner has accepted the new session.
      Effect.uninterruptible(fromPromise(async () => {
        await onSuccess(session);
        announceSessionChange();
      }))), {
      failure(error) { setError(messageFor(error)); setBusy(false); },
    });
  }
  return (
    <AccessPanel>
      <Typography component="h1" variant="h5" sx={{ fontWeight: 650, letterSpacing: '-.02em' }}>
        {register ? '创建账号' : '欢迎回来'}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1, lineHeight: 1.65 }}>
        {register ? '注册后由管理员为你开通资源或工作空间权限。' : '登录 GKD Arena，继续你的工作。'}
      </Typography>
      <Tabs
        value={register ? 1 : 0}
        onChange={(_, v) => switchForm(v === 1)}
        variant="fullWidth"
        aria-label="账号入口"
        sx={{
          mt: 2.75,
          mb: 3,
          borderBottom: 1,
          borderColor: 'divider',
          minHeight: 46,
          '& .MuiTab-root': { minHeight: 46, borderRadius: '8px 8px 0 0', fontWeight: 600 },
          '& .Mui-selected': { bgcolor: '#f2ecfb' },
          '& .MuiTab-root:hover': { bgcolor: 'action.hover' },
        }}
      >
        <Tab disabled={busy} icon={<LogIn size={18} />} iconPosition="start" label="登录" />
        <Tab disabled={busy} icon={<UserRoundPlus size={18} />} iconPosition="start" label="注册" />
      </Tabs>
      <Stack component="form" spacing={2.25} onSubmit={submit} autoComplete="on" noValidate>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          autoComplete="username"
          autoFocus
          name="username"
          label="用户名"
          fullWidth
          disabled={busy}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={checked && !!nameProblem}
          helperText={
            checked && nameProblem
              ? nameProblem
              : register
                ? '2 至 32 个字符，支持汉字、字母、数字和 . _ -'
                : undefined
          }
          slotProps={{ htmlInput: { spellCheck: false, autoCapitalize: 'none' } }}
        />
        <PasswordField
          key={register ? 'new' : 'current'}
          value={password}
          current={!register}
          onChange={setPassword}
          disabled={busy}
          error={checked ? passwordProblem : ''}
          hint={register ? passwordHint : ''}
        />
        {register && (
          <PasswordField
            value={confirm}
            label="确认密码"
            onChange={setConfirm}
            disabled={busy}
            error={checked && password !== confirm ? '两次密码输入不一致' : ''}
          />
        )}
        <Box sx={{ pt: 0.75 }}>
          <Button
            variant="contained"
            disableElevation
            fullWidth
            size="large"
            type="submit"
            endIcon={!busy && <ArrowRight size={18} />}
            sx={{ height: 48 }}
            disabled={busy}
          >
            {busy ? (register ? '正在注册…' : '正在登录…') : register ? '注册账号' : '登录'}
          </Button>
        </Box>
      </Stack>
    </AccessPanel>
  );
}

export function Waiting() {
  const account = useAccount()!;
  const [changing, setChanging] = useState(false),
    [changed, setChanged] = useState(false);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [checked, setChecked] = useState(false);
  useEffect(() => {
    if (!checked) return;
    return Effect.runCallback(Effect.delay(Effect.sync(() => setChecked(false)), 3500));
  }, [checked]);
  const pending = useTaskSlot();
  const run = (action: () => Promise<void>, check = false) => {
    if (pending.busy) return;
    setBusy(true);
    setError('');
    return pending.start(fromPromise(async () => action()), {
      success: () => { if (check) setChecked(true); },
      failure: error => setError(messageFor(error)),
      settled: () => setBusy(false),
    });
  };
  return (
    <AccessPanel>
      <Stack sx={{ alignItems: 'flex-start', gap: 2 }}>
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            width: 56,
            height: 56,
            bgcolor: 'primary.light',
            color: 'primary.main',
            borderRadius: '16px',
          }}
        >
          <Clock3 size={30} />
        </Box>
        <Typography variant="h5" component="h1" sx={{ fontWeight: 650 }}>
          等待管理员授权
        </Typography>
        <Typography sx={{ overflowWrap: 'anywhere', lineHeight: 1.8 }} color="text.secondary">
          账号 <b>{account.user.username}</b> 已登录。管理员开通权限后，页面会自动更新。
        </Typography>
        {error && <Alert severity="error">{error}</Alert>}
        {changed && (
          <Alert severity="success" onClose={() => setChanged(false)}>
            密码已更新，其他设备已退出登录
          </Alert>
        )}
        {changing && (
          <PasswordDialog
            close={(saved) => {
              setChanging(false);
              setChanged(saved);
            }}
          />
        )}
        <Stack direction="row" sx={{ mt: 1, gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button
            disabled={busy}
            variant="contained"
            disableElevation
            startIcon={<RefreshCw size={17} />}
            onClick={() => void run(account.refresh, true)}
          >
            {checked ? '仍在等待授权' : '检查权限'}
          </Button>
          <Button disabled={busy} startIcon={<KeyRound size={17} />} onClick={() => setChanging(true)}>
            修改密码
          </Button>
          <Button disabled={busy} startIcon={<LogOut size={17} />} onClick={() => void run(account.signOut)}>
            退出登录
          </Button>
        </Stack>
      </Stack>
    </AccessPanel>
  );
}

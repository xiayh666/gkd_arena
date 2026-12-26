import { useEffect, useState, type ReactNode } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  Pagination,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Clock3,
  Download,
  Eye,
  History,
  PanelsTopLeft,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import {
  accountLabel,
  accountRequest,
  accessDetails,
  accessLabels,
  AccountError,
  messageFor,
  useAccount,
  type Access,
  type Member,
} from './account';
import { useNotifications } from '../ui/notifications';

const filters = { all: '全部', pending: '待授权', active: '已开通', disabled: '已停用' };
type Filter = keyof typeof filters;
type MembersPage = { counts: Record<Filter, number>; pageSize: number; users: Member[] };
type Change = { actor: string; created: number; previous: string; current: string };
const options: [Access, typeof Eye][] = [
  ['pending', Clock3],
  ['view', Eye],
  ['download', Download],
  ['workspace', PanelsTopLeft],
];
const stamp = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
function formatted(time: number) {
  return time ? stamp.format(new Date(time * 1000)) : '尚未登录';
}
function describe(status: string) {
  if (status.startsWith('disabled:')) return '已停用';
  return accessLabels[status as Access] ?? '未知';
}
function Identity({ user }: { user: Member }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5, minWidth: 0 }}>
      <Avatar
        sx={{
          width: 38,
          height: 38,
          bgcolor: user.disabled ? '#eeeaf0' : user.owner ? 'primary.main' : 'primary.light',
          color: user.disabled ? 'text.secondary' : user.owner ? 'white' : 'primary.dark',
          fontSize: 16,
          fontWeight: 600,
        }}
      >
        {user.owner ? <ShieldCheck size={20} /> : user.username.slice(0, 1).toUpperCase()}
      </Avatar>
      <Typography noWrap title={user.username} sx={{ fontWeight: 550 }} variant="body1">
        {user.username}
      </Typography>
    </Stack>
  );
}
function AccessHistory({ member }: { member: Member }) {
  const [items, setItems] = useState<Change[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    void accountRequest<{ events: Change[] }>('members/' + member.id + '/events', { signal: request.signal })
      .then((value) => setItems(value.events))
      .catch((e) => {
        if (!request.signal.aborted) setError(messageFor(e));
      });
    return () => request.abort();
  }, [member.id]);
  if (error) return <Alert severity="error">{error}</Alert>;
  if (!items) return <LinearProgress />;
  return (
    <Stack divider={<Divider />}>
      {items.map((item, i) => (
        <Box key={i} sx={{ py: 1.5 }}>
          <Typography variant="body1">
            {describe(item.previous)} → {describe(item.current)}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {item.actor} · {formatted(item.created)}
          </Typography>
        </Box>
      ))}
      <Box sx={{ py: 1.5 }}>
        <Typography>{items.length >= 20 ? '仅显示最近 20 次变更' : '注册账号'}</Typography>
        {items.length < 20 && (
          <Typography variant="body2" color="text.secondary">
            {formatted(member.created)}
          </Typography>
        )}
      </Box>
    </Stack>
  );
}

function EditMember({
  member,
  close,
}: {
  member: Member;
  close: (result: 'cancel' | 'refresh' | 'saved') => void;
}) {
  const [tab, setTab] = useState(0);
  const [access, setAccess] = useState<Access>(member.access);
  const [disabled, setDisabled] = useState(member.disabled);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [stale, setStale] = useState(false);
  const changed = access !== member.access || disabled !== member.disabled;
  const notify = useNotifications();
  const cancel = () => {
    if (!busy) close(stale ? 'refresh' : 'cancel');
  };
  const save = async () => {
    if (busy || !changed || stale) return;
    setBusy(true);
    setError('');
    try {
      await accountRequest('members/' + member.id, {
        method: 'PATCH',
        body: { access, disabled, revision: member.revision },
      });
      notify(
        disabled ? '已停用 ' + member.username + '，所有会话均已退出' : member.username + ' 的权限已更新',
        'success',
      );
      close('saved');
    } catch (e) {
      setError(messageFor(e));
      setStale(e instanceof AccountError && e.status === 409);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={cancel}
      aria-labelledby="account-editor"
      fullWidth
      maxWidth={false}
      slotProps={{
        paper: {
          sx: {
            width: 620,
            maxWidth: 'calc(100vw - 24px)',
            height: { xs: 744, sm: 646 },
            maxHeight: 'calc(100dvh - 24px)',
            m: 1.5,
            borderRadius: '12px',
            '& .MuiButton-root': { borderRadius: '8px' },
          },
        },
      }}
    >
      <DialogTitle
        id="account-editor"
        component="div"
        sx={{ px: 3, py: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}
      >
        <Identity user={member} />
        <Tooltip title="关闭">
          <IconButton aria-label="关闭" onClick={cancel} disabled={busy}>
            <X size={20} />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      <Tabs
        value={tab}
        onChange={(_, value) => setTab(value)}
        variant="fullWidth"
        aria-label="用户管理"
        sx={{ flexShrink: 0, '& .MuiTab-root': { minHeight: 52 }, '& .Mui-selected': { bgcolor: '#f3eefb' } }}
      >
        <Tab label="权限设置" icon={<SlidersHorizontal size={18} />} iconPosition="start" />
        <Tab label="变更记录" icon={<History size={18} />} iconPosition="start" />
      </Tabs>
      <DialogContent dividers sx={{ px: { xs: 2, sm: 3 }, py: 2 }}>
        {error && (
          <Alert severity="error" sx={{ mb: 1.5 }}>
            {error}
          </Alert>
        )}
        {tab === 1 ? (
          <AccessHistory member={member} />
        ) : (
          <>
            <RadioGroup
              aria-label="授权范围"
              value={access}
              onChange={(e) => setAccess(e.target.value as Access)}
              sx={{ gap: 1 }}
            >
              {options.map(([key, Icon]) => (
                <FormControlLabel
                  key={key}
                  value={key}
                  disabled={busy || stale || disabled}
                  control={<Radio size="small" />}
                  labelPlacement="start"
                  sx={{
                    mx: 0,
                    p: 1.25,
                    pl: 1.75,
                    justifyContent: 'space-between',
                    gap: 1,
                    border: 1,
                    borderRadius: '8px',
                    borderColor: access === key && !disabled ? 'primary.main' : 'divider',
                    bgcolor: access === key && !disabled ? '#f6f1ff' : 'transparent',
                    '&:hover': { bgcolor: disabled ? 'transparent' : '#f5f0fa' },
                    '&.Mui-disabled': { opacity: 0.64 },
                  }}
                  label={
                    <Stack component="span" direction="row" sx={{ alignItems: 'center', gap: 1.75 }}>
                      <Box
                        component="span"
                        sx={{ display: 'grid', color: access === key ? 'primary.main' : 'text.secondary' }}
                      >
                        <Icon size={20} />
                      </Box>
                      <Box component="span">
                        <Typography component="span" sx={{ display: 'block', fontWeight: 560, fontSize: 15 }}>
                          {accessLabels[key]}
                        </Typography>
                        <Typography component="span" color="text.secondary" variant="body2">
                          {accessDetails[key]}
                        </Typography>
                      </Box>
                    </Stack>
                  }
                />
              ))}
            </RadioGroup>
            <Divider sx={{ my: 1.75 }} />
            <FormControlLabel
              labelPlacement="start"
              sx={{ mx: 0, display: 'flex', justifyContent: 'space-between', gap: 2 }}
              control={
                <Switch
                  checked={disabled}
                  color="error"
                  disabled={busy || stale}
                  onChange={(e) => setDisabled(e.target.checked)}
                />
              }
              label={
                <Box component="span">
                  <Typography component="span" sx={{ display: 'block', fontSize: 15, fontWeight: 550 }}>
                    停用账号
                  </Typography>
                  <Typography component="span" variant="body2" color="text.secondary">
                    立即退出所有设备并禁止登录，保留原有权限设置。
                  </Typography>
                </Box>
              }
            />
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ py: 1.75, px: 3 }}>
        <Button onClick={cancel} disabled={busy}>
          {stale ? '刷新列表' : '取消'}
        </Button>
        <Button
          variant="contained"
          disabled={!changed || busy || stale}
          color={disabled ? 'error' : 'primary'}
          disableElevation
          onClick={() => void save()}
        >
          {busy ? '保存中…' : disabled ? '确认停用' : member.disabled ? '恢复账号' : '保存权限'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function Members({ navigation }: { navigation: ReactNode }) {
  const { pending, refresh } = useAccount()!;
  const [term, setTerm] = useState(''),
    [filter, setFilter] = useState<Filter>('all'),
    [page, setPage] = useState(1);
  const [data, setData] = useState<MembersPage>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Member>(),
    [round, setRound] = useState(0);
  const reload = () => {
    setRound((r) => r + 1);
    void refresh().catch(() => {});
  };
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({ q: term.trim(), filter, page: String(page) });
        void accountRequest<MembersPage>('members?' + params, { signal: controller.signal })
          .then((result) => {
            if (controller.signal.aborted) return;
            const last = Math.max(1, Math.ceil(result.counts[filter] / result.pageSize));
            if (page > last) {
              setPage(last);
              return;
            }
            setData(result);
            setError('');
          })
          .catch((e) => {
            if (!controller.signal.aborted) setError(messageFor(e));
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      term ? 240 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [filter, page, term, round, pending]);
  const pages = data ? Math.ceil(data.counts[filter] / data.pageSize) : 0;
  const columns = 'minmax(145px,1fr) minmax(112px,.6fr) 155px 155px 86px';
  return (
    <Box sx={{ display: 'flex', height: '100dvh', bgcolor: 'background.default' }}>
      {navigation}
      <Box
        component="main"
        sx={{
          flex: 1,
          minWidth: 0,
          overflow: 'auto',
          '& .MuiButton-root,& .MuiOutlinedInput-root': { borderRadius: '8px' },
        }}
      >
        <Stack
          direction="row"
          sx={{
            alignItems: 'center',
            px: { xs: 2, md: 3 },
            height: 64,
            gap: 1.25,
            borderBottom: 1,
            borderColor: 'divider',
          }}
        >
          <Users size={22} />
          <Typography component="h1" variant="h6" sx={{ flex: 1 }}>
            用户管理
          </Typography>
          <Tooltip title="刷新列表">
            <IconButton aria-label="刷新列表" onClick={reload}>
              <RefreshCw size={19} />
            </IconButton>
          </Tooltip>
        </Stack>
        <Box
          sx={{
            maxWidth: 1152,
            mx: 'auto',
            p: { xs: 2, md: 4 },
            '@container (max-width: 780px)': { p: 2 },
            containerType: 'inline-size',
          }}
        >
          <Stack
            direction={{ xs: 'column-reverse', lg: 'row' }}
            sx={{ justifyContent: 'space-between', gap: 1.75, mb: 2, alignItems: { lg: 'center' } }}
          >
            <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap' }} aria-label="用户筛选">
              {(Object.keys(filters) as Filter[]).map((key) => (
                <Chip
                  key={key}
                  onClick={() => {
                    setFilter(key);
                    setPage(1);
                  }}
                  aria-pressed={filter === key}
                  label={filters[key] + (data ? '  ' + data.counts[key] : '')}
                  variant={filter === key ? 'filled' : 'outlined'}
                  sx={{
                    borderRadius: '8px',
                    height: 36,
                    ...(filter === key
                      ? { bgcolor: 'primary.light', color: 'primary.dark', fontWeight: 600 }
                      : {}),
                  }}
                />
              ))}
            </Stack>
            <TextField
              size="small"
              placeholder="搜索用户名"
              type="search"
              value={term}
              sx={{ minWidth: 0, width: { lg: 280 } }}
              onChange={(e) => {
                setTerm(e.target.value);
                setPage(1);
              }}
              slotProps={{
                htmlInput: { 'aria-label': '搜索用户名' },
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <Search size={18} />
                    </InputAdornment>
                  ),
                },
              }}
            />
          </Stack>
          {error && (
            <Alert severity="error" action={<Button onClick={reload}>重试</Button>} sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          <Paper
            variant="outlined"
            sx={{ borderRadius: '12px', overflow: 'hidden', position: 'relative' }}
            aria-busy={loading}
          >
            {loading && (
              <LinearProgress sx={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3 }} />
            )}
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: columns,
                gap: 1.5,
                bgcolor: '#f6f1fb',
                fontSize: 14,
                color: 'text.secondary',
                py: 1.75,
                px: 2.5,
                '@container (max-width: 800px)': { display: 'none' },
              }}
            >
              {['用户名', '访问权限', '注册时间', '最近登录', '操作'].map((name, i) => (
                <Box key={name} sx={{ textAlign: i === 4 ? 'center' : 'left' }}>
                  {name}
                </Box>
              ))}
            </Box>
            <Stack divider={<Divider />}>
              {data?.users.map((user) => (
                <Box
                  key={user.id}
                  sx={{
                    display: 'grid',
                    alignItems: 'center',
                    gap: 1.5,
                    gridTemplateColumns: columns,
                    px: 2.5,
                    py: 2,
                    '&:hover': { bgcolor: '#faf6ff' },
                    '@container (max-width: 800px)': { gridTemplateColumns: 'minmax(0,1fr) auto', p: 1.75 },
                  }}
                >
                  <Identity user={user} />
                  <Chip
                    variant="outlined"
                    size="small"
                    label={accountLabel(user)}
                    sx={{ justifySelf: 'start', borderRadius: '6px' }}
                    color={
                      user.owner
                        ? 'primary'
                        : user.disabled
                          ? 'error'
                          : user.access === 'pending'
                            ? 'warning'
                            : 'default'
                    }
                  />
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ '@container (max-width: 800px)': { display: 'none' } }}
                  >
                    {formatted(user.created)}
                  </Typography>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ '@container (max-width: 800px)': { fontSize: 13 } }}
                  >
                    <Box
                      component="span"
                      sx={{ display: 'none', '@container (max-width: 800px)': { display: 'inline' } }}
                    >
                      最近登录{' '}
                    </Box>
                    {formatted(user.lastLogin)}
                  </Typography>
                  {user.owner ? (
                    <Typography sx={{ textAlign: 'center' }} variant="body2" color="text.secondary">
                      本人
                    </Typography>
                  ) : (
                    <Button
                      variant={!user.disabled && user.access === 'pending' ? 'outlined' : 'text'}
                      onClick={() => setEditing(user)}
                      sx={{ px: 1.5, minWidth: 64 }}
                    >
                      {!user.disabled && user.access === 'pending' ? '授权' : '管理'}
                    </Button>
                  )}
                </Box>
              ))}
              {!loading && !data?.users.length && !error && (
                <Box sx={{ px: 2, py: 7, textAlign: 'center' }}>
                  <Typography color="text.secondary">
                    {term ? '没有找到匹配的用户' : filter === 'pending' ? '没有待授权的用户' : '暂无用户'}
                  </Typography>
                </Box>
              )}
            </Stack>
            {pages > 1 && (
              <Stack sx={{ alignItems: 'center', p: 2 }}>
                <Pagination
                  count={pages}
                  page={page}
                  onChange={(_, p) => setPage(p)}
                  color="primary"
                  size="small"
                />
              </Stack>
            )}
          </Paper>
        </Box>
      </Box>
      {editing && (
        <EditMember
          member={editing}
          close={(result) => {
            setEditing(undefined);
            if (result !== 'cancel') reload();
          }}
        />
      )}
    </Box>
  );
}

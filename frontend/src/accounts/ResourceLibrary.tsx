import { Suspense, useEffect, useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  IconButton,
  InputAdornment,
  InputLabel,
  LinearProgress,
  MenuItem,
  Pagination,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Archive,
  Box as Cube,
  Boxes,
  Download,
  File,
  FlaskConical,
  FolderOpen,
  Map,
  PackageOpen,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { downloads, formatSize } from '../downloads/library';
import { useCovers } from '../downloads/covers';
import { peer } from '../downloads/peer';
import { useSaveResource } from '../downloads/PeerTransfer';
import { canDownload, useAccount } from './account';
import { LaunchProgress } from './LaunchProgress';
import { DevicePreviewModel as Preview } from '../downloads/ModelPreview';

type Pack = {
  id: string;
  series: string;
  name: string;
  category: string;
  version: string;
  description: string;
  icon: string;
  size: number;
  file_count: number;
  formats: string[];
  tags: string[];
  files_url: string;
  download_url: string;
};
type Asset = {
  name: string;
  filename: string;
  group: string;
  format: string;
  size: number;
  sha256: string;
  download_url: string;
};
type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  revision: string;
  facets: { categories?: string[]; groups?: string[]; formats?: string[] };
};

export function libraryPath(path: string) {
  if (!path.startsWith('/api/v1/resources/')) throw Error('资源地址无效');
  return path.replace('/api/v1/', '/api/library/');
}

function useCatalog<T>(url: string) {
  const [data, setData] = useState<Page<T>>();
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(
      async () => {
        try {
          const result = await peer.json<Page<T>>(url, { signal: controller.signal });
          if (!Array.isArray(result.items) || !result.facets) throw Error('资源目录格式不正确');
          if (!controller.signal.aborted) {
            setData(result);
            setError('');
          }
        } catch (e) {
          if (!controller.signal.aborted)
            setError(e instanceof Error && e.name === 'Error' ? e.message : '资源库连接失败，请检查网络');
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      },
      url.includes('q=') ? 240 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, round]);
  return { data, loading, error, reload: () => setRound((n) => n + 1) };
}

function Cover({ pack }: { pack: Pack }) {
  const covers = useCovers();
  const key =
    pack.series === 'heavy'
      ? 'heavy-' + pack.version + '.webp'
      : pack.series === 'infantry'
        ? 'infantry.webp'
        : pack.id === 'devices'
          ? 'preview-dji-gm6020.webp'
          : '';
  const image = covers[key];
  const Icon =
    ({ map: Map, boxes: Boxes, flask: FlaskConical } as Record<string, typeof Cube>)[pack.icon] ??
    PackageOpen;
  return (
    <Box
      sx={{
        display: 'grid',
        placeItems: 'center',
        height: 144,
        position: 'relative',
        bgcolor: '#f5f1fa',
        color: 'primary.main',
        overflow: 'hidden',
        backgroundImage: 'radial-gradient(#bdb0d152 0.8px, transparent 0.8px)',
        backgroundSize: '14px 14px',
      }}
    >
      {image ? (
        <Box
          component="img"
          alt=""
          src={image}
          sx={{
            width: '100%',
            height: 144,
            objectFit: 'contain',
            mixBlendMode: 'multiply',
            p: pack.id === 'devices' ? 2 : 0,
          }}
        />
      ) : (
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            width: 80,
            height: 80,
            borderRadius: '24px',
            backgroundColor: '#e8dff7',
            border: '1px solid #d6c8ef',
          }}
        >
          <Icon size={42} strokeWidth={1.45} />
        </Box>
      )}
    </Box>
  );
}

function SearchBox({
  query,
  onChange,
  label,
}: {
  query: string;
  onChange: (q: string) => void;
  label: string;
}) {
  return (
    <TextField
      size="small"
      type="search"
      placeholder={label}
      value={query}
      onChange={(e) => onChange(e.target.value)}
      sx={{ flex: 1, minWidth: 140, '& .MuiOutlinedInput-root': { borderRadius: '8px' } }}
      slotProps={{
        htmlInput: { 'aria-label': label },
        input: {
          startAdornment: (
            <InputAdornment position="start">
              <Search size={18} />
            </InputAdornment>
          ),
        },
      }}
    />
  );
}

function archive(pack: Pack) {
  return {
    name: pack.name,
    filename: pack.id + '-' + pack.version + '.zip',
    path: libraryPath(pack.download_url),
    size: pack.size,
    archive: true,
  };
}

function PackDetails({ pack, close, download }: { pack: Pack; close: () => void; download: boolean }) {
  const save = useSaveResource();
  const [query, setQuery] = useState(''),
    [group, setGroup] = useState(''),
    [page, setPage] = useState(1);
  const [model, setModel] = useState<{ name: string; url: string }>(),
    [previewError, setPreviewError] = useState('');
  const params = new URLSearchParams({ limit: '20', offset: String((page - 1) * 20) });
  if (query.trim()) params.set('q', query.trim());
  if (group) params.set('group', group);
  const base = libraryPath(pack.files_url);
  const { data, loading, error, reload } = useCatalog<Asset>(
    base + (base.includes('?') ? '&' : '?') + params,
  );
  const [groups, setGroups] = useState<string[]>([]);
  useEffect(() => {
    if (data && !query && !group && !loading) setGroups(data.facets.groups ?? []);
  }, [data, query, group, loading]);
  const closePreview = () => {
    setPreviewError('');
    setModel(undefined);
  };
  return (
    <Dialog
      open
      onClose={model ? closePreview : close}
      fullWidth
      maxWidth={false}
      aria-labelledby="pack-title"
      slotProps={{
        paper: {
          sx: {
            width: 790,
            height: 644,
            m: 1.5,
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 'calc(100dvh - 24px)',
            borderRadius: '12px',
            '& .MuiButton-root,& .MuiOutlinedInput-root': { borderRadius: '8px' },
          },
        },
      }}
    >
      <DialogTitle id="pack-title" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pb: 1 }}>
        <Box component="span" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {model?.name || pack.name + ' · v' + pack.version}
        </Box>
        <Tooltip title="关闭">
          <IconButton aria-label="关闭" onClick={model ? closePreview : close}>
            <X size={20} />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      {model ? (
        <DialogContent sx={{ position: 'relative', display: 'flex', p: 0 }}>
          {previewError ? (
            <Alert severity="error">{previewError}</Alert>
          ) : (
            <Suspense fallback={<LinearProgress aria-label="正在加载三维视图" sx={{ width: '100%' }} />}>
              <Box sx={{ position: 'relative', flex: 1, minWidth: 0 }}>
                <Preview
                  url={model.url}
                  onReady={() => {}}
                  onDefer={closePreview}
                  onError={setPreviewError}
                />
              </Box>
            </Suspense>
          )}
        </DialogContent>
      ) : (
        <>
          <Stack direction="row" sx={{ px: 3, pt: 1, pb: 2, gap: 1.5, flexWrap: 'wrap' }}>
            <SearchBox
              label="搜索包内文件"
              query={query}
              onChange={(q) => {
                setQuery(q);
                setPage(1);
              }}
            />
            {groups.length > 1 && (
              <FormControl size="small" sx={{ width: { xs: '100%', sm: 196 } }}>
                <InputLabel id="group-filter">分组</InputLabel>
                <Select
                  value={group}
                  labelId="group-filter"
                  label="分组"
                  onChange={(e) => {
                    setGroup(e.target.value);
                    setPage(1);
                  }}
                >
                  <MenuItem value="">全部分组</MenuItem>
                  {groups.map((name) => (
                    <MenuItem key={name} value={name}>
                      {name}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
          </Stack>
          {loading && <LinearProgress aria-label="正在读取文件列表" />}
          <DialogContent dividers sx={{ py: 0, px: { xs: 2, sm: 3 }, minHeight: 100 }}>
            {error ? (
              <Alert severity="error" sx={{ mt: 2 }} action={<Button onClick={reload}>重试</Button>}>
                {error}
              </Alert>
            ) : (
              <Stack divider={<Divider />}>
                {data?.items.map((file) => {
                  const asset =
                    download && file.format === 'GLB'
                      ? downloads.packs.flatMap((p) => p.files).find((f) => f.sha256 === file.sha256)
                      : undefined;
                  return (
                    <Stack
                      direction="row"
                      key={file.filename}
                      sx={{ alignItems: 'center', gap: { xs: 1, sm: 1.75 }, py: 1.5 }}
                    >
                      <Box
                        sx={{
                          display: { xs: 'none', sm: 'grid' },
                          placeItems: 'center',
                          width: 38,
                          height: 38,
                          borderRadius: '8px',
                          bgcolor: '#f4eefb',
                          color: 'primary.main',
                        }}
                      >
                        <File size={19} />
                      </Box>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                          {file.name}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {[file.group, file.format, formatSize(file.size)].filter(Boolean).join(' · ')}
                        </Typography>
                      </Box>
                      {asset && (
                        <Tooltip title="三维预览">
                          <IconButton
                            aria-label={'预览 ' + file.name}
                            onClick={() => setModel({ name: file.name, url: asset.url })}
                          >
                            <Cube size={19} />
                          </IconButton>
                        </Tooltip>
                      )}
                      {download && (
                        <Tooltip title="下载文件">
                          <IconButton
                            onClick={() =>
                              save({
                                name: file.name,
                                filename: file.filename,
                                path: libraryPath(file.download_url),
                                size: file.size,
                                hash: file.sha256,
                              })
                            }
                            color="primary"
                            aria-label={'下载 ' + file.name}
                          >
                            <Download size={19} />
                          </IconButton>
                        </Tooltip>
                      )}
                    </Stack>
                  );
                })}
                {data && !loading && !data.total && (
                  <Typography sx={{ py: 5, textAlign: 'center' }} color="text.secondary">
                    没有符合条件的文件
                  </Typography>
                )}
              </Stack>
            )}
          </DialogContent>
        </>
      )}
      <DialogActions sx={{ px: { xs: 1.5, sm: 3 }, py: 1.5, flexWrap: 'wrap', gap: 1 }}>
        {model ? (
          <Button onClick={closePreview}>返回文件列表</Button>
        ) : (
          <>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              {data && data.total > 20 ? (
                <Pagination
                  count={Math.ceil(data.total / 20)}
                  size="small"
                  siblingCount={0}
                  page={page}
                  onChange={(_, p) => setPage(p)}
                />
              ) : (
                <Typography variant="body2" color="text.secondary">
                  共 {data?.total ?? pack.file_count} 个文件
                </Typography>
              )}
            </Box>
            {download ? (
              <Button
                variant="contained"
                startIcon={<Archive size={17} />}
                disableElevation
                onClick={() => save(archive(pack))}
              >
                下载整包 ZIP
              </Button>
            ) : (
              <Button onClick={close}>关闭</Button>
            )}
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

export function ResourceLibrary({ navigation, switcher }: { navigation: ReactNode; switcher: ReactNode }) {
  const { user } = useAccount()!;
  const download = canDownload(user);
  const save = useSaveResource();
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState(''),
    [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Pack>();
  const params = new URLSearchParams({ limit: '24', offset: String((page - 1) * 24) });
  if (query.trim()) params.set('q', query.trim());
  if (category) params.set('category', category);
  const { data, error, loading, reload } = useCatalog<Pack>('/api/library/resources?' + params);
  const [categories, setCategories] = useState<string[]>([]);
  useEffect(() => {
    if (data && !loading && !category && !query) setCategories(data.facets.categories ?? []);
  }, [data, loading, category, query]);
  return (
    <Box sx={{ display: 'flex', height: '100dvh', bgcolor: 'background.default' }}>
      {navigation}
      <Box
        component="main"
        sx={{ flex: 1, minWidth: 0, overflowY: 'auto', '& .MuiButton-root': { borderRadius: '8px' } }}
      >
        <Stack
          direction="row"
          sx={{
            alignItems: 'center',
            gap: 1.25,
            minHeight: 64,
            borderBottom: 1,
            borderColor: 'divider',
            px: { xs: 2, md: 3 },
            flexWrap: 'wrap',
          }}
        >
          <PackageOpen size={21} />
          <Typography component="h1" variant="h6" sx={{ flex: 1 }}>
            下载中心
          </Typography>
          {!download && <Chip size="small" label="仅浏览" sx={{ borderRadius: '6px' }} />}
          <Tooltip title="刷新资源库">
            <IconButton aria-label="刷新资源库" onClick={reload}>
              <RefreshCw size={19} />
            </IconButton>
          </Tooltip>
        </Stack>
        <Stack spacing={2.5} sx={{ maxWidth: 1180, mx: 'auto', p: { xs: 2, md: 4 } }}>
          {switcher}
          {error && (
            <Alert severity="error" action={<Button onClick={reload}>重试</Button>}>
              {error}
            </Alert>
          )}
          <Stack direction={{ xs: 'column', lg: 'row' }} sx={{ alignItems: { lg: 'center' }, gap: 1.75 }}>
            <SearchBox
              label="搜索资源包、型号或标签"
              query={query}
              onChange={(q) => {
                setQuery(q);
                setPage(1);
              }}
            />
            <Stack direction="row" sx={{ gap: 0.75, flexWrap: 'wrap' }}>
              {['', ...categories].map((value) => (
                <Chip
                  key={value}
                  label={value || '全部'}
                  aria-pressed={category === value}
                  variant={category === value ? 'filled' : 'outlined'}
                  onClick={() => {
                    setCategory(value);
                    setPage(1);
                  }}
                  sx={{
                    borderRadius: '8px',
                    height: 34,
                    ...(category === value ? { bgcolor: 'primary.light', color: 'primary.dark' } : {}),
                  }}
                />
              ))}
            </Stack>
          </Stack>
          {loading && !data && !error && <LaunchProgress embedded label="正在读取资源目录" action={<Button variant="outlined" onClick={reload}>重试</Button>} />}
          {loading && !!data && <LinearProgress aria-label="正在更新资源目录" />}
          <Box
            sx={{
              display: 'grid',
              gap: 2,
              gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,294px),1fr))',
            }}
          >
            {data?.items.map((pack) => (
              <Card
                variant="outlined"
                key={pack.id}
                sx={{
                  borderRadius: '12px',
                  display: 'flex',
                  flexDirection: 'column',
                  bgcolor: 'white',
                  transition: 'border-color .18s,box-shadow .18s',
                  '&:hover': { borderColor: '#c4b2df', boxShadow: '0 4px 16px #4731640a' },
                }}
              >
                <CardActionArea
                  onClick={() => setSelected(pack)}
                  aria-label={pack.name + ' v' + pack.version + ' 文件列表'}
                  sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    justifyContent: 'flex-start',
                    flex: 1,
                  }}
                >
                  <Cover pack={pack} />
                  <Box sx={{ p: 2, pb: 1.5 }}>
                    <Stack direction="row" sx={{ alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
                      <Typography
                        component="h2"
                        variant="subtitle1"
                        sx={{ fontWeight: 650, overflowWrap: 'anywhere' }}
                      >
                        {pack.name}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        v{pack.version}
                      </Typography>
                    </Stack>
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, lineHeight: 1.6 }}>
                      {pack.description}
                    </Typography>
                  </Box>
                </CardActionArea>
                <Stack
                  direction="row"
                  sx={{
                    pl: 2,
                    pr: 1,
                    py: 1,
                    gap: 0.75,
                    alignItems: 'center',
                    borderTop: 1,
                    borderColor: 'divider',
                  }}
                >
                  <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
                    {pack.file_count} 个文件 · {formatSize(pack.size)}
                  </Typography>
                  <Tooltip title="查看文件">
                    <IconButton
                      aria-label={'查看文件 ' + pack.name + ' ' + pack.version}
                      onClick={() => setSelected(pack)}
                    >
                      <FolderOpen size={19} />
                    </IconButton>
                  </Tooltip>
                  {download && (
                    <Tooltip title="下载整包 ZIP">
                      <IconButton
                        color="primary"
                        aria-label={'下载整包 ' + pack.name + ' ' + pack.version}
                        onClick={() => save(archive(pack))}
                      >
                        <Download size={19} />
                      </IconButton>
                    </Tooltip>
                  )}
                </Stack>
              </Card>
            ))}
          </Box>
          {!loading && !error && !data?.total && (
            <Typography color="text.secondary" sx={{ py: 5, textAlign: 'center' }}>
              没有符合条件的资源包
            </Typography>
          )}
          {data && data.total > 24 && (
            <Pagination count={Math.ceil(data.total / 24)} page={page} onChange={(_, p) => setPage(p)} />
          )}
        </Stack>
      </Box>
      {selected && <PackDetails pack={selected} close={() => setSelected(undefined)} download={download} />}
    </Box>
  );
}

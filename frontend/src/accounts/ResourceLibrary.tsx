import {useQuery} from '../ui/useQuery';
import {assets, libraryPath, packs, type Pack} from './library';
import { Suspense, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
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
  ChevronRight,
  Map,
  PackageOpen,
  Search,
  X,
} from 'lucide-react';
import { formatSize } from '../downloads/library';
import {ResourceContent, ResourceFilters, ResourceList} from '../downloads/DownloadCenter';
import {useDownloads} from '../downloads/DownloadGate';
import {useScoped} from '../ui/useScoped';
import { useCovers } from '../downloads/useCovers';
import { useSaveResource } from '../downloads/PeerTransfer';
import { canDownload, useAccount } from './account';
import { LaunchProgress } from './LaunchProgress';
import { DevicePreviewModel as Preview } from '../downloads/ModelPreview';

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
    <Box component="span" sx={{display:'grid', placeItems:'center', flexShrink:0,
      width:62, height:52, color:'text.secondary', bgcolor:'#f7f8fa', borderRadius:'8px',
      '@container (max-width: 420px)':{width:36, height:36}}}>
      {image
        ? <Box component="img" alt="" src={image}
            sx={{width:'100%', height:'100%', minWidth:0, minHeight:0, objectFit:'contain', mixBlendMode:'multiply'}}/>
        : <Icon size={23} strokeWidth={1.6}/>}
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
  const library = useDownloads();
  useScoped(() => library.hold, [library, pack]);
  const [query, setQuery] = useState(''),
    [group, setGroup] = useState(''),
    [page, setPage] = useState(1);
  const [model, setModel] = useState<{ name: string; url: string }>(),
    [previewError, setPreviewError] = useState('');
  const params = new URLSearchParams({ limit: '20', offset: String((page - 1) * 20) });
  if (query.trim()) params.set('q', query.trim());
  if (group) params.set('group', group);
  const base = libraryPath(pack.files_url);
  const url = base + (base.includes('?') ? '&' : '?') + params;
  const {data, loading, error: failure, reload} = useQuery(url, () => assets(url));
  const error = failure?.message;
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
            bgcolor: '#fff',
            overflowWrap: 'anywhere',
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
                      ? library.packs.flatMap((p) => p.files).find((f) => f.sha256 === file.sha256)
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
                          bgcolor: '#f7f8fa',
                          color: 'text.secondary',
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
      <DialogActions disableSpacing sx={{ px: { xs: 1.5, sm: 3 }, py: 1.5, flexWrap: 'wrap', gap: 1 }}>
        {model ? (
          <Button onClick={closePreview}>返回文件列表</Button>
        ) : (
          <>
            <Box sx={{ flex: '1 1 216px', minWidth: 0 }}>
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

export function ResourceLibrary() {
  const { user } = useAccount()!;
  const download = canDownload(user);
  const save = useSaveResource();
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState(''),
    [cursor, setCursor] = useState({page:1, revision:''});
  const {page, revision} = cursor;
  const [selected, setSelected] = useState<Pack>();
  const params = new URLSearchParams({ limit: '24', offset: String((page - 1) * 24) });
  if (revision) params.set('revision', revision);
  if (query.trim()) params.set('q', query.trim());
  if (category) params.set('category', category);
  const url = '/api/library/resources?' + params;
  const {data, loading, error: failure, reload} = useQuery(url, () => packs(url));
  function refresh() {
    if (revision) setCursor({page:1, revision:''});
    else reload();
  }
  const error = failure?.message;
  const [categories, setCategories] = useState<string[]>();
  const opening = !categories && !data && !error && !query && !category && !revision;
  useEffect(() => {
    if (data && !loading && !category && !query) setCategories(data.facets.categories ?? []);
  }, [data, loading, category, query]);
  return (
    <ResourceContent refreshLabel="刷新资源库" refresh={refresh}
      status={!download && <Chip size="small" label="仅浏览" variant="outlined"/>}>
      {error && <Alert severity="error" action={<Button onClick={refresh}>重试</Button>}>{error}</Alert>}
      <ResourceFilters label="搜索资源包、型号或标签" query={query} setQuery={value => {
        setQuery(value);
        setCursor({page:1, revision:''});
      }} filters={['', ...(categories ?? [])]} filter={category} setFilter={value => {
        setCategory(value);
        setCursor({page:1, revision:''});
      }}/>
      {loading && opening && (
        <Box sx={{'& .arena-opening.embedded':{minHeight:162, gap:2}, '& .arena-meter':{width:'min(312px, 100%)'}}}>
          <LaunchProgress embedded label="正在读取资源目录" action={<Button variant="outlined" onClick={refresh}>重试</Button>}/>
        </Box>
      )}
      {loading && !opening && <LinearProgress aria-label="正在更新资源目录"/>}
      {!!data?.items.length && <ResourceList>
        {data.items.map(pack => (
          <Stack key={pack.id} component="article" direction="row"
            sx={{alignItems:'center', pl:2, pr:1, py:1, gap:.5,
              '@container (max-width: 420px)':{pl:1.25, pr:.5}}}>
            <ButtonBase onClick={() => setSelected(pack)} aria-label={'查看文件 ' + pack.name + ' ' + pack.version}
              sx={{flex:1, minWidth:0, textAlign:'left', gap:1.5, py:.5, borderRadius:'8px',
                '&:hover':{bgcolor:'action.hover'},
                '&.Mui-focusVisible':{outline:'2px solid', outlineColor:'primary.main'},
                '@container (max-width: 420px)':{gap:1, '& > .lucide-chevron-right':{display:'none'}}}}>
              <Cover pack={pack}/>
              <Box component="span" sx={{flex:1, minWidth:0, overflowWrap:'anywhere'}}>
                <Typography component="span" sx={{display:'block', fontWeight:500, fontSize:15}}>
                  {pack.name} <Typography component="span" variant="body2" color="text.secondary">v{pack.version}</Typography>
                </Typography>
                {pack.description && <Typography component="span" variant="body2" color="text.secondary"
                  sx={{display:'block', mt:.25}}>{pack.description}</Typography>}
                <Typography component="span" variant="caption" color="text.secondary">
                  {pack.file_count} 个文件 · {formatSize(pack.size)}
                </Typography>
              </Box>
              <ChevronRight size={18} aria-hidden/>
            </ButtonBase>
            {download && (
              <Tooltip title="下载整包 ZIP">
                <IconButton color="primary" aria-label={'下载整包 ' + pack.name + ' ' + pack.version}
                  onClick={() => save(archive(pack))}>
                  <Download size={19}/>
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        ))}
      </ResourceList>}
      {!loading && !error && !data?.total && (
        <Typography color="text.secondary" sx={{py:5, textAlign:'center'}}>没有符合条件的资源包</Typography>
      )}
      {data && data.total > 24 && (
        <Pagination count={Math.ceil(data.total / 24)} page={page} size="small" siblingCount={0}
          onChange={(_, page) => setCursor({page, revision:data.revision})}/>
      )}
      {selected && <PackDetails pack={selected} close={() => setSelected(undefined)} download={download}/>}
    </ResourceContent>
  );
}

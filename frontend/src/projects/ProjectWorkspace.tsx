import type {ReactNode} from 'react';
import {useStorageKey} from '../accounts/account';
import {AppBar, Box, Button, Card, CardActionArea, CardContent, Chip, Toolbar, Typography} from '@mui/material';
import {FolderOpen, Layers, RefreshCw} from 'lucide-react';
import {CardProgress, PreparedView} from '../ui/PreparedView';
import {usePreparedView} from '../ui/usePreparedView';
import * as Effect from 'effect/Effect';
import {fromPromise} from '../core/tasks';
import {afterTask, task} from '../core/preparation';
import {useNotifications} from '../ui/notifications';
import {downloads} from '../downloads/library';
import {sceneSource, type SceneSource} from '../scene/scene-source';
import {offlineEditor} from '../simulation/engine';
import type {ProjectEditorProps} from './ProjectEditor';

interface Props extends Omit<ProjectEditorProps, 'projectId' | 'initial' | 'preparation' | 'onExit'> {
  selected: string | null;
  activeProjectId: string;
  projects: {id: string}[];
  onOpen: (id: string) => void;
  onBack: () => void;
  navigation: ReactNode;
  expanded: boolean;
  busy: boolean;
}

type ProjectContent = {
  Editor: typeof import('./ProjectEditor').default;
  initial: SceneSource;
  browser: boolean;
};
const catalogVersion = task(downloads.hold);
const editorModule = task(fromPromise(() => import('./ProjectEditor')));

export default function ProjectWorkspace(props: Props) {
  const {selected, activeProjectId, onOpen, onBack, expanded, busy, navigation, projects, ...editor} = props;
  const notify = useNotifications();
  const prefix = useStorageKey('');
  const view = usePreparedView<ProjectContent>({
    selected, onOpen, onBack,
    onError: message => notify('项目加载失败：' + message, 'error'),
    plan(id, firstFrame) {
      const browser = !!editor.browserSimulation || id !== activeProjectId;
      const scene = sceneSource(id, browser && !offlineEditor, prefix);
      return {
        content: afterTask([catalogVersion, editorModule, scene], (_, module, initial) => Effect.succeed({
          Editor: module.default, initial, browser,
        })),
        ready: firstFrame,
      };
    },
  });
  const content = view.content;
  const items = projects.length ? projects : [{id: activeProjectId}];
  const width = expanded ? 240 : 80;

  return <Box className={selected ? undefined : 'app-shell'}
    sx={selected ? {display:'flex', height:'100dvh', overflow:'hidden'} : undefined}>
    {!selected && <AppBar position="fixed" elevation={0} className="app-bar"
      sx={{width:'calc(100% - ' + width + 'px)', ml:width + 'px'}}>
      <Toolbar>
        <Layers size={24}/>
        <Typography variant="h6" sx={{ml:1.5, flexGrow:1}}>GKD Arena</Typography>
        <Chip size="small" label={editor.connected ? '已连接' : '未连接'} color={editor.connected ? 'success' : 'default'}/>
      </Toolbar>
    </AppBar>}
    {navigation}
    <Box component="main" className={selected ? undefined : 'main-content'} sx={{flex:1, minWidth:0}}>
      {!selected && <>
        <Toolbar/>
        <Box className="page-content">
          <Box sx={{display:'flex', justifyContent:'flex-end', mb:2}}>
            <Button variant="outlined" startIcon={<RefreshCw size={17}/>} disabled={busy} onClick={editor.onRefresh}>刷新</Button>
          </Box>
          <Box className="card-grid">
            {items.map(({id}) => {
              const opening = view.opening === id;
              return <Card key={id} variant="outlined" sx={{position:'relative'}}>
                <CardActionArea disabled={busy} aria-busy={opening} onClick={() => view.open(id)}
                  sx={{display:'flex', height:'100%', alignItems:'flex-start', justifyContent:'flex-start'}}>
                  <CardContent>
                    <FolderOpen size={28}/>
                    <Typography component="h2" variant="h6" sx={{mt:2, overflowWrap:'anywhere'}}>{id}</Typography>
                  </CardContent>
                </CardActionArea>
                {opening && <CardProgress label={'正在加载项目 ' + id}/>}
              </Card>;
            })}
          </Box>
        </Box>
      </>}
      {view.id && <PreparedView view={view} label="项目" className="editor-fullscreen"
        data-project-preparing={!!view.opening || undefined}>
        {content && <content.Editor {...editor} key={view.id} projectId={view.id} initial={content.initial}
          preparation={view.preparation} browserSimulation={content.browser}
          disabled={editor.disabled || !view.visible} onExit={onBack}/>}
      </PreparedView>}
    </Box>
  </Box>;
}

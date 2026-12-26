import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen} from '../fixtures/render';
import {useEffect, useState} from 'react';
import {renderLibrary} from '../fixtures/downloads';
import ProjectWorkspace from '@/projects/ProjectWorkspace';
import type {ProjectEditorProps} from '@/projects/ProjectEditor';
import {Notifications} from '@/ui/notifications';
import {sceneDocument, workspace} from '../fixtures/workspace';

const state = vi.hoisted(() => ({mounts:0, editor:undefined as ProjectEditorProps | undefined}));
vi.mock('@/projects/ProjectEditor', () => ({
  default:(props:ProjectEditorProps) => {
    state.editor = props;
    useEffect(() => { state.mounts++; }, []);
    return <canvas data-testid={'canvas-' + props.projectId}/>;
  },
}));

const open = vi.fn();
const fetcher = vi.fn(async (url:RequestInfo | URL, _init?:RequestInit) => {
  const path = String(url);
  const id = path === '/api/v1/project' ? 'demo' : 'heavy';
  const value = path.includes('/scenes/') ? sceneDocument : {...workspace, id};
  return {ok:true, json:async () => value};
});

function Harness({phase='configured', route=null}:{phase?:string; route?:string|null}) {
  const [selected, select] = useState(route);
  return <Notifications>
    <ProjectWorkspace selected={selected} activeProjectId="demo" projects={[{id:'demo'},{id:'heavy'}]}
      scene={{id:'demo',phase,robots:[],physics_running:false,competition_enabled:false}}
      catalog={null} disabled={false}
      onOpen={id=>{open(id);select(id);}} onBack={()=>select(null)} navigation={<nav/>}
      expanded={!selected} busy={false}/>
    <output data-testid="location">{selected ?? 'directory'}</output>
  </Notifications>;
}

beforeEach(() => { vi.stubGlobal('fetch', fetcher); });
afterEach(() => {
  cleanup();
  state.mounts = 0;
  state.editor = undefined;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

test.each(['configured','running','stopped','failed'])('cards omit phase %s and load nothing before a click', phase => {
  render(<Harness phase={phase}/>);
  const card = screen.getByRole('button',{name:'demo'});
  expect(card).toHaveTextContent(/^demo$/);
  expect(card.querySelector('.MuiChip-root')).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

test('a card holds the model index before navigation, until the editor exits', async () => {
  const {library: downloads, mount} = renderLibrary();
  const initial = downloads.packs;
  const next = initial.slice();
  downloads.accept(1, 'initial', initial);
  mount(<Harness/>);
  fireEvent.click(screen.getByRole('button',{name:'demo'}));
  await screen.findByTestId('canvas-demo');
  expect(open).not.toHaveBeenCalled();
  downloads.accept(1, 'next', next);
  expect(downloads.packs).toBe(initial);
  await act(async () => { state.editor!.preparation!.onReady(); });
  expect(open).toHaveBeenCalledOnce();
  expect(downloads.packs).toBe(initial);
  mount(<></>);
  await vi.waitFor(() => expect(downloads.packs).toBe(next));
});

test('waits for the first frame and reveals the same editor exactly once', async () => {
  render(<Harness/>);
  const card = screen.getByRole('button',{name:'demo'});
  fireEvent.click(card);
  fireEvent.click(card);
  expect(card).toHaveAttribute('aria-busy','true');
  expect(screen.getByRole('progressbar',{name:'正在加载项目 demo'})).toBeVisible();
  const canvas = await screen.findByTestId('canvas-demo');
  expect(canvas).not.toBeVisible();
  expect(state.editor?.disabled).toBe(true);
  expect(screen.getByTestId('location')).toHaveTextContent('directory');
  const preparation = state.editor!.preparation!;
  await act(async () => { preparation.onReady(); preparation.onReady(); });
  expect(open).toHaveBeenCalledExactlyOnceWith('demo');
  expect(screen.getByTestId('canvas-demo')).toBe(canvas);
  expect(canvas).toBeVisible();
  expect(state.editor?.disabled).toBe(false);
  expect(state.editor?.preparation).toBeUndefined();
  expect(state.mounts).toBe(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('a late frame or failure from a different project cannot win a later click', async () => {
  render(<Harness/>);
  fireEvent.click(screen.getByRole('button',{name:'demo'}));
  await screen.findByTestId('canvas-demo');
  const first = state.editor!.preparation!;
  fireEvent.click(screen.getByRole('button',{name:'heavy'}));
  await screen.findByTestId('canvas-heavy');
  const second = state.editor!.preparation!;
  await act(async () => { first.onReady(); first.onLoadError('过期'); first.onDefer(); });
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(state.editor?.browserSimulation).toBe(true);
  expect(state.editor?.initial.workspace.id).toBe('heavy');
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/project','/api/v1/project/scenes/demo-scene',
    '/api/v1/projects/heavy','/api/v1/projects/heavy/scenes/demo-scene',
  ]);
  expect(fetcher.mock.calls.every(([,init]) => init?.method === 'GET')).toBe(true);
  await act(async () => { second.onReady(); });
  expect(open).toHaveBeenCalledExactlyOnceWith('heavy');
});

test('deferring downloads and failing a model load allow retry of the same project', async () => {
  render(<Harness/>);
  const card = screen.getByRole('button',{name:'demo'});
  fireEvent.click(card);
  await screen.findByTestId('canvas-demo');
  const deferred = state.editor!.preparation!;
  act(() => deferred.onDefer());
  expect(card).toHaveAttribute('aria-busy','false');
  expect(screen.queryByTestId('canvas-demo')).toBeNull();
  fireEvent.click(card);
  await screen.findByTestId('canvas-demo');
  const failed = state.editor!.preparation!;
  act(() => failed.onLoadError('模型不可用'));
  expect(await screen.findByRole('alert')).toHaveTextContent('模型不可用');
  expect(screen.queryByRole('progressbar')).toBeNull();
  fireEvent.click(card);
  await screen.findByTestId('canvas-demo');
  await act(async () => { deferred.onReady(); failed.onReady(); });
  expect(open).not.toHaveBeenCalled();
  await act(async () => { state.editor!.preparation!.onReady(); });
  expect(open).toHaveBeenCalledExactlyOnceWith('demo');
});

test('a direct link waits for the restored scene and never pushes the same route', async () => {
  sessionStorage.setItem('arena.scene.draft.v1.heavy.scene', 'saved');
  fetcher.mockResolvedValueOnce({ok:true,json:async () => ({
    ...workspace, id:'heavy', scenes:[...workspace.scenes,{...workspace.scenes[0],key:'saved'}],
  })});
  fetcher.mockResolvedValueOnce({ok:true,json:async () => ({...sceneDocument, key:'saved'})});
  render(<Harness route="heavy"/>);
  expect(screen.getByRole('progressbar',{name:'正在加载项目'})).toBeVisible();
  const canvas = await screen.findByTestId('canvas-heavy');
  expect(fetcher.mock.calls[1][0]).toBe('/api/v1/projects/heavy/scenes/saved');
  expect(state.editor?.initial.saved.key).toBe('saved');
  expect(canvas).not.toBeVisible();
  const preparation = state.editor!.preparation!;
  await act(async () => { preparation.onReady(); });
  act(() => preparation.onDefer());
  expect(canvas).toBeVisible();
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('a project read failure returns to the directory without mounting an empty editor', async () => {
  fetcher.mockRejectedValueOnce(Error('连接超时'));
  render(<Harness route="demo"/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('项目加载失败：连接超时');
  expect(screen.getByRole('button',{name:'demo'})).toHaveAttribute('aria-busy','false');
  expect(state.mounts).toBe(0);
});

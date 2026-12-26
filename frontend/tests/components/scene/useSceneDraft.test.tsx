import * as Effect from 'effect/Effect';
import {fixtureWorkbench} from '../../fixtures/workbench';
import { afterEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  waitFor,
  screen,
} from "../../fixtures/render";
import { Notifications } from "@/ui/notifications";
import { useSceneDraft } from "@/scene/useSceneDraft";
import type { SceneDocument, Workspace } from "@/api";
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});
function setup() {
  let document: SceneDocument = {
    key: "main",
    revision: "one",
    document: {
      id: "main",
      robots: [
        {
          id: "a",
          template: "robot",
          translation_m: [0, 0, 0],
          yaw_rad: 0,
          programs: null,
        },
      ],
    },
  };
  const workspace: Workspace = {
    id: "project",
    loaded_scene: "main",
    loaded_revision: "one",
    scenes: [{ key: "main", id: "main", robot_count: 1, revision: "one" }],
    templates: [
      {
        key: "robot",
        definition_id: "robot",
        version: "1.0.0",
        programs: ["control"],
      },
    ],
  };
  let conflict = false;
  const fetch = vi.fn(async (url: RequestInfo | URL, options?: RequestInit) => {
    const path = String(url);
    if (path.endsWith("/project"))
      return { ok: true, json: async () => structuredClone(workspace) };
    if (path.endsWith("/load")) {
      workspace.loaded_scene = document.key;
      workspace.loaded_revision = document.revision;
      return { ok: true, json: async () => ({ loaded: true }) };
    }
    if (options?.method === "PUT") {
      if (conflict)
        return {
          ok: false,
          json: async () => ({ message: "revision conflict" }),
        };
      const body = JSON.parse(String(options.body));
      document = {
        key: path.split("/").at(-1)!,
        revision: "two",
        document: body.document,
      };
      return { ok: true, json: async () => structuredClone(document) };
    }
    return { ok: true, json: async () => structuredClone(document) };
  });
  vi.stubGlobal("fetch", fetch);
  return {
    initial: structuredClone({workspace, scoped:false, saved:document, draft:document.document}),
    fetch,
    restartBackend: () => {
      workspace.loaded_scene = "default-scene";
      workspace.loaded_revision = "default-revision";
    },
    fail: () => {
      conflict = true;
    },
  };
}
// 保存与应用分离，位置修改不改变当前运行版本；保存后须显式加载。
test("editing, saving and loading have independent states", async () => {
  const server = setup(),
    onLoaded = vi.fn();
  const { result } = renderHook(() => useSceneDraft(server.initial), {
    wrapper: Notifications, overrides:fixtureWorkbench({invalidate:Effect.sync(onLoaded)}),
  });
  await waitFor(() => expect(result.current.applied).toBe(true));
  act(() =>
    result.current.setDraft((d) =>
      d
        ? {
            ...d,
            robots: d.robots.map((r) => ({ ...r, translation_m: [1, 2, 3] })),
          }
        : d,
    ),
  );
  expect(result.current.dirty).toBe(true);
  await act(() => result.current.save());
  expect(result.current.dirty).toBe(false);
  expect(result.current.applied).toBe(false);
  expect(server.fetch).toHaveBeenCalledWith(
    "/api/v1/project/scenes/main",
    expect.objectContaining({
      method: "PUT",
      body: expect.stringContaining('"translation_m":[1,2,3]'),
    }),
  );
  await act(() => result.current.load());
  expect(result.current.applied).toBe(true);
  expect(onLoaded).toHaveBeenCalledOnce();
});

test("preparing run reloads the editor scene after a backend restart", async () => {
  const server = setup();
  const { result } = renderHook(() => useSceneDraft(server.initial), {wrapper:Notifications, overrides:fixtureWorkbench()});
  await waitFor(() => expect(result.current.applied).toBe(true));
  server.restartBackend();
  let prepared = false;
  await act(async () => { prepared = await result.current.prepareRun(); });
  expect(prepared).toBe(true);
  expect(server.fetch).toHaveBeenCalledWith(
    "/api/v1/project/scenes/main/load",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ revision: "one" }) }),
  );
  expect(result.current.saved?.key).toBe("main");
});
test("an unsuccessful stop or changed workspace can never trigger a restart", async () => {
  const server = setup();
  const operate = vi.fn(() => Effect.succeed(false));
  const {result} = renderHook(() => useSceneDraft(server.initial), {
    wrapper:Notifications, overrides:fixtureWorkbench({operate}),
  });
  await act(() => result.current.startScene(true));
  expect(operate).toHaveBeenCalledExactlyOnceWith("scene/stop", "停止故障场景");
  server.restartBackend();
  await act(() => result.current.startScene(true));
  expect(operate).toHaveBeenCalledOnce();
  expect(await screen.findByText(/运行场景已变更/)).toBeVisible();
});

test("repeated launch clicks share the foreground slot and submit one start", async () => {
  const server = setup();
  const operate = vi.fn(() => Effect.succeed(true));
  const {result} = renderHook(() => useSceneDraft(server.initial), {
    wrapper:Notifications, overrides:fixtureWorkbench({operate}),
  });
  await act(async () => {
    await Promise.all([result.current.startScene(false), result.current.startScene(false)]);
  });
  expect(operate).toHaveBeenCalledExactlyOnceWith("scene/start", "启动场景");
});

// 保存冲突保留草稿，空的新场景也必须视为未保存。
test("conflicts preserve edits and new empty scenes remain dirty", async () => {
  const server = setup();
  const { result } = renderHook(() => useSceneDraft(server.initial), {
    wrapper: Notifications, overrides:fixtureWorkbench(),
  });
  await waitFor(() => expect(result.current.saved).not.toBeNull());
  await act(() => result.current.create("second"));
  expect(result.current.dirty).toBe(true);
  server.fail();
  await act(() => result.current.save());
  expect(result.current.draft?.id).toBe("second");
  expect(result.current.dirty).toBe(true);
  expect(await screen.findByText("revision conflict")).toBeVisible();
  await act(() => result.current.discard());
  expect(result.current.dirty).toBe(false);
  expect(result.current.saved?.revision).toBe("one");
  expect(result.current.draft?.id).toBe("main");
});

// 直接运行时先保存当前草稿，再加载保存版本；冲突必须阻止运行准备成功。
test('preparing run applies the current edit and rejects conflicts',async()=>{
 const server=setup();
 const {result}=renderHook(()=>useSceneDraft(server.initial),{wrapper:Notifications, overrides:fixtureWorkbench()});
 await waitFor(()=>expect(result.current.saved).not.toBeNull());
 act(()=>result.current.setDraft(d=>d?{...d,robots:d.robots.map(r=>({...r,translation_m:[2,3,.02]}))}:d));
 let prepared=false;await act(async()=>{prepared=await result.current.prepareRun();});
 expect(prepared).toBe(true);expect(result.current.applied).toBe(true);
 const writes=server.fetch.mock.calls.map(([url,options])=>({url:String(url),method:options?.method}));
 expect(writes.findIndex(c=>c.method==='PUT')).toBeLessThan(writes.findIndex(c=>c.url.endsWith('/load')));
 act(()=>result.current.setDraft(d=>d?{...d,id:'changed'}:d));server.fail();
 await act(async()=>{prepared=await result.current.prepareRun();});
 expect(prepared).toBe(false);expect(result.current.dirty).toBe(true);
 expect(result.current.draft?.id).toBe('changed');
});

// 场景复制读取指定源；保持固定PROTO、程序和位姿，原场景不被修改。
test('copy scene creates a separate unsaved draft from the requested source',async()=>{
  const server=setup();
  const {result}=renderHook(()=>useSceneDraft(server.initial),{wrapper:Notifications, overrides:fixtureWorkbench()});
  await waitFor(()=>expect(result.current.saved).not.toBeNull());
  await act(()=>result.current.create('copy','main'));
  expect(result.current.saved?.key).toBe('copy');
  expect(result.current.saved?.revision).toBe('');
  expect(result.current.draft?.robots[0].id).toBe('a');
  expect(result.current.draft?.id).toBe('copy');
  expect(result.current.dirty).toBe(true);
  expect(server.fetch.mock.calls.every(call=>!call[1]?.method||call[1]?.method==='GET')).toBe(true);
  await act(()=>result.current.discard());
  expect(result.current.draft?.id).toBe('main');
});

test('saving retains undo history and undo marks the saved scene dirty again',async()=>{
  const server=setup();const {result}=renderHook(()=>useSceneDraft(server.initial),{wrapper:Notifications, overrides:fixtureWorkbench()});
  await waitFor(()=>expect(result.current.saved).not.toBeNull());
  act(()=>result.current.setDraft(d=>d?{...d,robots:[]}:d));
  await act(()=>result.current.save());expect(result.current.dirty).toBe(false);
  act(()=>result.current.undo());expect(result.current.draft?.robots).toHaveLength(1);expect(result.current.dirty).toBe(true);
  act(()=>result.current.redo());expect(result.current.dirty).toBe(false);
});

test('batched scene edits use a single current snapshot and clipboard changes do not consume undo history', () => {
  const {initial} = setup();
  const {result} = renderHook(() => useSceneDraft(initial), {wrapper:Notifications, overrides:fixtureWorkbench()});
  const selected: Array<string | null | undefined> = [];
  act(() => {
    const apply = result.current.applyEdit;
    apply({type:'addRobot', key:'robot'}, receipt => selected.push(receipt.selection));
    apply({type:'addRobot', key:'robot'}, receipt => selected.push(receipt.selection));
    apply({type:'copy', id:'robot-1'});
  });
  expect(selected).toEqual(['robot-1', 'robot-2']);
  expect(result.current.draft?.robots.map(item => item.id)).toEqual(['a', 'robot-1', 'robot-2']);
  act(() => result.current.undo());
  expect(result.current.draft?.robots.map(item => item.id)).toEqual(['a', 'robot-1']);
  expect(result.current.clipboard?.item.id).toBe('robot-1');
  act(() => result.current.undo());
  expect(result.current.dirty).toBe(false);
  expect(result.current.canUndo).toBe(false);
  expect(window.sessionStorage.getItem('arena.scene.draft.v1.project')).toBeNull();
});

test('a retained edit cannot reach another scene after switching away and back', async () => {
  const {initial} = setup();
  const {result} = renderHook(() => useSceneDraft(initial), {wrapper:Notifications, overrides:fixtureWorkbench()});
  const stale = result.current.applyEdit;
  await act(() => result.current.create('another'));
  await act(() => result.current.discard());
  const accepted = vi.fn();
  act(() => stale({type:'remove', id:'a'}, accepted));
  expect(accepted).not.toHaveBeenCalled();
  expect(result.current.canUndo).toBe(false);
  expect(result.current.draft?.robots).toHaveLength(1);
  // Discard confirms first. The stale command's warning is the next
  // notification and must not replace the unacknowledged confirmation.
  expect(screen.getByText(/已放弃未保存修改/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', {name:'关闭'}));
  expect(await screen.findByText(/场景已切换/)).toBeVisible();
});

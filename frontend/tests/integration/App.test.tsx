import { afterEach, beforeEach, expect, test, vi } from "vitest";
// These application flows cross several asynchronous workspaces and menus.
vi.setConfig({ testTimeout: 15000 });
import {useEffect} from "react";
const viewport = vi.hoisted(() => ({hold:false, ready:undefined as (() => void) | undefined}));
vi.mock("@/scene/SceneViewport", () => ({
  default: ({onReady}:{onReady?:() => void}) => {
    useEffect(() => {
      viewport.ready = onReady;
      if (viewport.hold || !onReady) return;
      const timer = setTimeout(onReady, 0);
      return () => clearTimeout(timer);
    }, [onReady]);
    return <div>三维场景视口</div>;
  },
}));
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "../fixtures/render";
vi.mock("@/devices/DeviceModelViewport",()=>({default:(props:any)=>{useEffect(()=>props.onReady(),[props.onReady]);return <canvas data-ready="true"/>;}}));
vi.mock("@/robots/RobotModel", () => ({ default: () => <div>机器人模型预览</div> }));
vi.mock("@/navigation/NavigationMap", () => ({ default: () => <div>导航地图</div> }));
import App from "@/App";
import { catalog, data, sceneDocument, workspace } from "../fixtures/workspace";

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)", media: query,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  })));
  for (const name of ["localStorage", "sessionStorage"]) {
    const values = new Map<string, string>();
    Object.defineProperty(window, name, {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      },
    });
  }
  window.history.replaceState(null, "", "/projects");
});
afterEach(() => {
  cleanup();
  viewport.hold = false;
  viewport.ready = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test('settings keeps the same navigation and scopes manifest loading to the resource section', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<App loading={<div>清单暂不可用</div>}/>);
  const nav = await screen.findByRole('navigation',{name:'主导航'});
  const settings = within(nav).getByRole('button',{name:'设置'});
  expect(within(nav).queryByRole('button',{name:/下载中心|资源中心/})).toBeNull();
  expect(screen.getByRole('button',{name:'收起导航'})).toBeVisible();
  act(() => settings.focus());
  fireEvent.mouseDown(settings);
  fireEvent.mouseUp(settings);
  fireEvent.click(settings);
  expect(await screen.findByRole('heading',{name:'设置'})).toBeVisible();
  expect(window.location.pathname).toBe('/settings');
  expect(screen.getByRole('navigation',{name:'主导航'})).toBe(nav);
  expect(within(nav).getByRole('button',{name:'设置'})).toBe(settings);
  expect(settings).toHaveAttribute('aria-current','page');
  expect(settings).toHaveFocus();
  const categories = within(screen.getByLabelText('设置分类'));
  const storage = categories.getByRole('button',{name:'浏览器存储'});
  const consoleSettings = categories.getByRole('button',{name:'仿真控制台'});
  expect(storage).toHaveAttribute('aria-current','page');
  expect(screen.queryByRole('combobox',{name:'日志级别'})).toBeNull();
  expect(screen.queryByText('清单暂不可用')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'展开导航'}));
  fireEvent.click(consoleSettings);
  expect(window.location.pathname).toBe('/settings/console');
  expect(consoleSettings).toHaveAttribute('aria-current','page');
  expect(screen.getByRole('button',{name:'收起导航'})).toBeVisible();
  expect(screen.getByRole('combobox',{name:'日志级别'})).toBeVisible();
  expect(screen.queryByRole('button',{name:'管理本机资源'})).toBeNull();
  fireEvent.click(storage);
  fireEvent.click(screen.getByRole('button',{name:'管理本机资源'}));
  await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/settings/resources?tab=local'));
  expect(categories.getByRole('button',{name:'资源中心'})).toHaveAttribute('aria-current','page');
  expect(screen.getByText('清单暂不可用')).toBeVisible();
  expect(screen.getByRole('navigation',{name:'主导航'})).toBe(nav);
  expect(settings).toHaveAttribute('aria-current','page');
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(within(nav).getByRole('button',{name:'项目'}));
  expect(window.location.pathname).toBe('/projects');
  expect(settings).not.toHaveAttribute('aria-current');
  fireEvent.click(settings);
  expect(screen.getByRole('button',{name:'展开导航'})).toBeVisible();
});

test.each([
  ['/resources','?tab=library#packs'],
  ['/resources/','?target=server&tab=local&filter=a%20b#download'],
])('legacy resource entry %s replaces its history entry without losing search or hash', async (path, suffix) => {
  window.history.replaceState(null, '', path + suffix);
  const push = vi.spyOn(window.history, 'pushState');
  render(<App loading={<div>清单加载中</div>}/>);
  await screen.findByText('清单加载中');
  expect(location.pathname + location.search + location.hash).toBe('/settings/resources' + suffix);
  expect(push).not.toHaveBeenCalled();
  const nav = within(screen.getByRole('navigation',{name:'主导航'}));
  expect(nav.getByRole('button',{name:'设置'})).toHaveAttribute('aria-current','page');
  const categories = within(screen.getByLabelText('设置分类'));
  expect(categories.getByRole('button',{name:'资源中心'})).toHaveAttribute('aria-current','page');
  fireEvent.click(categories.getByRole('button',{name:'仿真控制台'}));
  expect(location.pathname + location.search + location.hash).toBe('/settings/console');
  expect(screen.getByRole('combobox',{name:'日志级别'})).toBeVisible();
});

// Share the port fixture, not the router, DOM or progress of another scenario.
async function openDirectory() {
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => ({
    ok: true,
    json: async () =>
      String(url).endsWith("/device-models") ? {models:catalog.device_models.map(definition=>({definition,revision:"builtin",read_only:true}))} : String(url).endsWith("/variants") ? [{id:"default",revision:"base",prototype:"Base.proto",visual:null,spec:{name:"基础",colors:{},motors:{yaw:"DJI_GM6020"}}}] : String(url).endsWith("/status")
        ? data
        : String(url).endsWith("/catalog")
          ? catalog
          : String(url).endsWith("/project")
            ? workspace
            : String(url).includes("/project/scenes/")
              ? sceneDocument
              : { id: "op-1", state: "completed" },
  }));
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  await screen.findByRole("heading", { name: "demo-scene" });
  return fetch;
}

test("project cards open the dock and the live status bar switches to the console", async () => {
  await openDirectory();
  expect(
    screen.getByRole("navigation", { name: "主导航" }).textContent,
  ).toMatch(/项目机器人设备/);
  expect(
    screen.queryByRole("button", { name: "启动场景" }),
  ).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /demo-scene/ })); });
  // The first entry also loads the scene editor module.
  await screen.findByRole("tablist",{name:"场景导航标签页"},{timeout:5000});
  for (const name of [
    "场景导航标签页",
    "场景工作区标签页",
    "属性面板标签页",
  ]) {
    expect(screen.getByRole("tablist", { name })).toBeInTheDocument();
  }
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "启动场景" })).toBeEnabled(),
  );
  const statusBar = screen.getByLabelText("场景状态栏");
  expect(statusBar.textContent).toBe("");
  const connection = within(statusBar).getByRole("button", { name: "连接状态：已连接" });
  expect(within(statusBar).getByRole("button", { name: "场景状态：已加载" })).toBeInTheDocument();
  expect(within(statusBar).getByRole("button", { name: "运行状态：已停止" })).toBeInTheDocument();
  expect(within(statusBar).getByRole("button", { name: "物理步进：未运行" })).toBeInTheDocument();
  fireEvent.mouseOver(connection);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("连接状态：已连接 · 查看控制台");
  fireEvent.mouseLeave(connection);
  fireEvent.click(connection);
  expect(screen.getByRole("tab", { name: "控制台" })).toHaveAttribute("aria-selected", "true");
  expect(
    screen.queryByRole("button", { name: "新建场景" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button", {name:"项目菜单"})).toBeNull();
  expect(screen.queryByRole("button", {name:"保存场景"})).toBeNull();
});

test("view and scene menus keep layout, duplication and new scene actions separate", async () => {
  await openEditorFixture();
  const statusBar = screen.getByLabelText("场景状态栏");
  fireEvent.click(screen.getByRole("button", {name:"视图"}));
  const views = await screen.findByRole("menu", {name:"视图"});
  expect(within(views).getByRole("menuitem", {name:"恢复默认布局"})).toBeVisible();
  expect(within(views).getByRole("menuitem", {name:"场景视图"})).toHaveAttribute("aria-description", "已打开");
  expect(within(views).getByRole("menuitem", {name:"CAN 监视"})).toHaveAttribute("aria-description", "未打开");
  expect(within(views).queryByRole("menuitem", {name:"运行诊断"})).toBeNull();
  fireEvent.keyDown(views, {key:"Escape"});
  await waitFor(() => expect(views).not.toBeInTheDocument());
  expect(screen.queryByRole("tab", {name:"场景"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"场景"}));
  const scenes = await screen.findByRole("dialog", {name:"场景管理"});
  expect(within(scenes).queryByLabelText("搜索场景")).toBeNull();
  fireEvent.click(within(scenes).getByRole("button", {name:"管理场景 demo-scene"}));
  const actions = await screen.findByRole("menu", {name:"项目场景操作"});
  expect(within(actions).queryByRole("menuitem", {name:"打开场景"})).toBeNull();
  fireEvent.click(within(actions).getByRole("menuitem", {name:"复制为新场景"}));
  const copy = await screen.findByRole("dialog", {name:"复制为新场景"});
  fireEvent.click(within(copy).getByRole("button", {name:"取消"}));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(within(statusBar).getByRole("button", {name:"场景状态：已加载"}));
  const scenePicker = await screen.findByRole("dialog", {name:"场景管理"});
  fireEvent.click(within(scenePicker).getByRole("button", {name:"新建场景"}));
  const create = await screen.findByRole("dialog", {name:"新建场景"});
  fireEvent.click(within(create).getByRole("button", {name:"取消"}));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("robot status, program actions and the empty console reflect the selected scene", async () => {
  const fetch = await openEditorFixture();
  const statusBar = screen.getByLabelText("场景状态栏");
  fireEvent.click(await screen.findByRole("tab", { name: "层级" }));
  expect(screen.queryByRole("tab", { name: "运行状态" })).not.toBeInTheDocument();
  fireEvent.click(within(statusBar).getByRole("button", { name: "机器人状态 · 暂无异常" }));
  const issues = await screen.findByRole("dialog", { name: "机器人异常" });
  expect(issues).toHaveTextContent("暂无机器人异常");
  expect(issues).not.toHaveTextContent("robot-a");
  fireEvent.keyDown(issues, { key: "Escape" });
  await waitFor(() => expect(issues).not.toBeInTheDocument());
  fireEvent.click(within(screen.getByLabelText("层级面板")).getByRole("button", { name: "robot-a" }));
  fireEvent.click(screen.getByRole("tab", { name: "属性" }));
  expect(
    screen.getByRole("button", { name: "robot-a 的 control 程序 重启" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "控制台" }));
  expect(screen.getByText("空空如也~")).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "场景视图" }));
  expect(screen.getByText("空空如也~")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "启动场景" }));
  await screen.findByText("启动场景：完成");
  expect(fetch).toHaveBeenCalledWith(
    "/api/v1/scene/start",
    expect.objectContaining({ method: "POST" }),
  );
  expect(
    screen.getByRole("button", { name: "展开导航" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回项目" }));
  expect(await screen.findByRole("heading", {name:"demo-scene"})).toBeVisible();
});

test("robot modules and device details retain the main navigation on each route", async () => {
  await openDirectory();
  const navigation = screen.getByRole("navigation", {name:"主导航"});
  const robots = within(navigation).getByRole("button", {name:"机器人"});
  const devices = within(navigation).getByRole("button", {name:"设备"});
  fireEvent.click(robots);
  expect(robots).toHaveAttribute("aria-current","page");
  expect(screen.getByRole("heading", { name: "infantry" })).toBeInTheDocument();
  expect(screen.queryByText("未就绪")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /infantry/ }));
  expect(screen.queryByText("未就绪")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /重启/ }),
  ).not.toBeInTheDocument();
  expect(await screen.findByRole("region", { name: "模块配置" }, {timeout: 5000})).toHaveTextContent(
    "机器人定义",
  );
  fireEvent.click(screen.getByRole("treeitem", { name: "电机 yaw" }));
  expect(screen.getByRole("region", { name: "模块配置" })).toHaveTextContent(
    "yaw_joint",
  );
  fireEvent.click(screen.getByRole("tab", {name:"接口"}));
  fireEvent.click(screen.getByRole("treeitem", { name: "CAN can0" }));
  expect(screen.getByRole("region", { name: "接口配置" })).toHaveTextContent(
    "虚拟 CAN",
  );
  expect(
    screen.getByRole("button", { name: "展开导航" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回机器人" }));
  fireEvent.click(devices);
  expect(devices).toHaveAttribute("aria-current","page");
  expect(screen.getByRole("navigation", {name:"主导航"})).toBe(navigation);
  expect(screen.queryByText("命令上限")).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: /DJI_GM6020/ }));
  expect(await screen.findByLabelText("命令上限")).toBeInTheDocument();
  expect(screen.queryByRole("navigation",{name:"面包屑"})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"返回设备"}));
  expect(screen.getByText("DJI_GM6020")).toBeInTheDocument();
  expect(screen.getByLabelText("设备型号库")).toBeInTheDocument();
});
test('navigating to a different project waits for its frame and preserves its mounted viewport', async () => {
  viewport.hold = true;
  const documents: Record<string, unknown> = {
    '/api/v1/status': data,
    '/api/v1/catalog': catalog,
    '/api/v1/project': workspace,
    '/api/v1/directory': {projects:[{id:workspace.id}, {id:'heavy'}]},
    '/api/v1/projects/heavy': {...workspace, id:'heavy'},
    '/api/v1/projects/heavy/scenes/demo-scene': sceneDocument,
  };
  const fetcher = vi.fn(async (url:RequestInfo | URL, _init?:RequestInit) => ({
    ok:true, json:async () => documents[String(url)],
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<App/>);
  const card = await screen.findByRole('button',{name:'heavy'});
  fireEvent.click(card);
  const surface = await screen.findByText('三维场景视口', {}, {timeout:5000});
  expect(window.location.pathname).toBe('/projects');
  expect(card).toHaveAttribute('aria-busy','true');
  expect(surface).not.toBeVisible();
  expect(screen.queryByRole('button',{name:'启动仿真'})).toBeNull();
  await act(async () => { viewport.ready!(); });
  await waitFor(() => expect(window.location.pathname).toBe('/projects/heavy'));
  expect(screen.getByText('三维场景视口')).toBe(surface);
  expect(surface).toBeVisible();
  expect(screen.getByRole('button',{name:'启动仿真'})).toBeVisible();
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/projects/heavy'))).toHaveLength(2);
  expect(fetcher.mock.calls.every(([,init]) => init?.method === 'GET')).toBe(true);
});

async function openProjectLink() {
  viewport.hold = true;
  window.history.replaceState(null, "", "/projects/demo-scene");
  render(<App/>);
  // Explicitly supply the renderer event before querying the dock's controls.
  const surface = await screen.findByText("三维场景视口", {}, {timeout:5000});
  expect(surface).not.toBeVisible();
  await act(async () => { viewport.ready!(); });
  expect(surface).toBeVisible();
  expect(window.location.pathname).toBe("/projects/demo-scene");
}

async function openEditorFixture() {
  const fetcher = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
    const path = String(url);
    return Response.json(path.endsWith('/catalog') ? catalog : path.endsWith('/project') ? workspace
      : path.endsWith('/directory') ? {projects:[{id:workspace.id}]}
      : path.includes('/project/scenes/') ? sceneDocument
      : path === '/api/v1/scene/start' ? {id:'op-1', state:'completed'} : data);
  });
  vi.stubGlobal('fetch', fetcher);
  await openProjectLink();
  return fetcher;
}

test('hierarchy keeps the scene visible when collapsed and opens actions on the focused child', async () => {
  await openEditorFixture();
  const hierarchy = within(await screen.findByLabelText('层级面板'));
  expect(hierarchy.queryByRole('button', {name:/管理对象|更多操作|^添加$/})).toBeNull();
  const scene = hierarchy.getByRole('button', {name:'demo-scene'});
  fireEvent.click(hierarchy.getByRole('button', {name:'折叠场景'}));
  await waitFor(() => expect(hierarchy.queryByRole('list', {name:'场景对象'})).toBeNull());
  expect(scene).toBeVisible();
  const toggle = hierarchy.getByRole('button', {name:'展开场景'});
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  const children = await hierarchy.findByRole('list', {name:'场景对象'});
  const robot = within(children).getByRole('button', {name:'robot-a'});
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  fireEvent.contextMenu(scene);
  const sceneMenu = await screen.findByRole('menu', {name:'层级操作'});
  expect(within(sceneMenu).getByRole('menuitem', {name:'折叠层级'})).toBeInTheDocument();
  expect(within(sceneMenu).getByRole('menuitem', {name:'添加机器人'})).toHaveAttribute('aria-haspopup','menu');
  fireEvent.keyDown(sceneMenu, {key:'Escape'});
  await waitFor(() => expect(sceneMenu).not.toBeInTheDocument());
  await act(async () => { robot.focus(); });
  expect(robot).toHaveFocus();
  await waitFor(() => expect(screen.getByRole('tab', {name:'层级'}).closest('.flexlayout__tabset-selected')).not.toBeNull());
  fireEvent.keyDown(robot, {key:'F10', shiftKey:true});
  const menu = await screen.findByRole('menu', {name:'层级操作'});
  expect(within(menu).getByRole('menuitem', {name:'重命名'})).toBeInTheDocument();
  expect(within(menu).queryByRole('menuitem', {name:'添加机器人'})).toBeNull();
  expect(within(menu).getByRole('menuitem',{name:'复制'})).toBeEnabled();
  expect(within(menu).getByRole('menuitem',{name:'删除'})).toBeEnabled();
  expect(within(menu).queryByRole('menuitem', {name:'折叠层级'})).toBeNull();
});

test('opening CAN from Debug marks it open in View until the dock tab is closed', async () => {
  const fetcher = await openEditorFixture();
  const tools = within(screen.getByRole('group', {name:'项目工具'}));
  const view = async () => {
    fireEvent.click(await tools.findByRole('button', {name:'视图'}));
    return screen.findByRole('menu', {name:'视图'});
  };
  fireEvent.click(tools.getByRole('button', {name:'调试'}));
  const debug = await screen.findByRole('menu', {name:'调试'});
  expect(within(debug).getByRole('menuitem', {name:'运行诊断'})).toBeVisible();
  fireEvent.keyDown(within(debug).getByRole('menuitem', {name:'电机与 CAN'}), {key:'ArrowRight'});
  const signals = await screen.findByRole('menu', {name:'电机与 CAN'});
  fireEvent.click(within(signals).getByRole('menuitem', {name:'CAN 监视'}));
  const tab = await screen.findByRole('tab', {name:'CAN 监视', selected:true});
  fireEvent.click(screen.getByRole('tab', {name:'场景视图'}));
  await waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'false'));
  const views = await view();
  expect(within(views).getByRole('menuitem', {name:'CAN 监视'})).toHaveAttribute('aria-description', '已打开');
  fireEvent.keyDown(views, {key:'Escape'});
  await waitFor(() => expect(views).not.toBeInTheDocument());
  fireEvent.contextMenu(tab);
  const actions = await screen.findByRole('menu', {name:'面板操作'});
  fireEvent.click(within(actions).getByRole('menuitem', {name:'关闭'}));
  await waitFor(() => expect(tab).not.toBeInTheDocument());
  const closed = await view();
  expect(within(closed).getByRole('menuitem', {name:'CAN 监视'})).toHaveAttribute('aria-description', '未打开');
  expect(fetcher.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
});

// 断连保留旧数据并禁止发送操作，恢复后允许重新提交。
test("disconnect and reconnect preserve state", async () => {
  let online = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (!online) throw Error("network unavailable");
      return {
        ok: true,
        json: async () =>
          String(url).endsWith("/catalog")
            ? catalog
            : String(url).endsWith("/project")
              ? workspace
              : String(url).includes("/project/scenes/")
                ? sceneDocument
                : data,
      };
    }),
  );
  await openProjectLink();
  const start = screen.getByRole("button", {name: "启动场景"});
  await waitFor(() => expect(start).toBeEnabled());
  online = false;
  fireEvent.click(screen.getByRole("button", {name:"场景"}));
  fireEvent.click(await screen.findByRole("button", {name:"刷新项目"}));
  await waitFor(() => expect(screen.queryByRole("dialog", {name:"场景管理"})).toBeNull());
  await screen.findByText(/连接已中断/);
  expect(within(screen.getByLabelText("场景状态栏")).getByRole("button", { name: "连接状态：未连接" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "启动场景" })).toBeDisabled();
  online = true;
  fireEvent.click(screen.getByRole("button", {name:"场景"}));
  fireEvent.click(await screen.findByRole("button", {name:"刷新项目"}));
  await waitFor(() => expect(screen.queryByRole("dialog", {name:"场景管理"})).toBeNull());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "启动场景" })).toBeEnabled(),
  );
  expect(within(screen.getByLabelText("场景状态栏")).getByRole("button", { name: "连接状态：已连接" })).toBeInTheDocument();
});

// 添加菜单按类型创建实体，属性编辑后的几何和质量进入同一场景保存载荷。
test('adds scene solids with editable dimensions and mass',async()=>{
 const initial=structuredClone(sceneDocument);let saved:any=null;
 const fetcher=vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>({ok:true,json:async()=>{
  const path=String(url);
  if(path.endsWith('/status'))return data;if(path.endsWith('/catalog'))return catalog;if(path.endsWith('/project'))return workspace;
  if(init?.method==='PUT'){saved=JSON.parse(String(init.body)).document;return {...initial,revision:'r2',document:saved};}
  return initial;
 }}));vi.stubGlobal('fetch',fetcher);await openProjectLink();
 fireEvent.contextMenu(await screen.findByLabelText('层级面板'));
 fireEvent.click(await screen.findByRole('menuitem',{name:'添加箱体'}));
 await screen.findByLabelText('物体标识');expect(screen.getByLabelText('物体标识')).toHaveValue('box-1');
 fireEvent.change(screen.getByLabelText('宽（m）'),{target:{value:'2'}});
 expect(within(screen.getByLabelText('场景状态栏')).getByRole('button',{name:'场景状态：未保存'})).toBeInTheDocument();
 fireEvent.click(screen.getByLabelText('固定物体'));fireEvent.change(screen.getByLabelText('质量（kg）'),{target:{value:'5'}});
 fireEvent.click(screen.getByRole('button',{name:'保存场景'}));
 await waitFor(()=>expect(saved?.objects?.[0]).toMatchObject({id:'box-1',geometry:{kind:'box',size_m:[2,1,1]},mass_kg:5,translation_m:[0,0,0.5]}));
 expect(saved.robots).toHaveLength(1);
 await waitFor(()=>expect(within(screen.getByLabelText('场景状态栏')).getByRole('button',{name:'场景状态：待加载'})).toBeInTheDocument());
});

// 切换只读取场景草稿；未保存修改阻止离开。
test('selects a saved scene from the toolbar without loading runtime and protects dirty edits', async () => {
 const second = {...structuredClone(sceneDocument), key:'second', revision:'second-revision', document:{...structuredClone(sceneDocument.document),id:'second'}};
 const project = {...workspace, scenes:[...workspace.scenes,{key:'second',id:'second',robot_count:1,revision:'second-revision'}]};
 const writes:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(url);
  if(init?.method && init.method!=='GET')writes.push(path);
  return {ok:true,json:async()=>path.endsWith('/status')?data:path.endsWith('/catalog')?catalog:path.endsWith('/project')?project:path.endsWith('/scenes/second')?second:sceneDocument};
 }));
 await openProjectLink();
 const trigger=await screen.findByRole('button',{name:'场景'});
 await waitFor(()=>expect(trigger).toBeEnabled());fireEvent.click(trigger);
 const picker=await screen.findByRole('dialog',{name:'场景管理'});
 fireEvent.click(within(picker).getByRole('button',{name:'second'}));
 await waitFor(()=>expect(trigger).toHaveTextContent('second'));
 expect(within(screen.getByLabelText('场景状态栏')).getByRole('button',{name:'场景状态：待加载'})).toBeInTheDocument();
 expect(writes).toEqual([]);
 fireEvent.keyDown(screen.getByLabelText('层级面板'),{key:'F10', shiftKey:true});
 fireEvent.click(await screen.findByRole('menuitem',{name:'添加箱体'}));
 fireEvent.click(trigger);
 const dirtyPicker=await screen.findByRole('dialog',{name:'场景管理'});
 expect(within(dirtyPicker).getByRole('button',{name:'demo-scene'})).toHaveAttribute('aria-disabled','true');
 expect(within(dirtyPicker).getByRole('button',{name:'新建场景'})).toHaveAttribute('aria-disabled','true');
 expect(trigger).toHaveTextContent('second');
 expect(writes).toEqual([]);
});

// 故障机器人不能被“场景运行中”掩盖，显式重新启动必须先停止成功再启动。
test('restarts a scene with a failed robot after confirming stop',async()=>{
 const state=structuredClone(data);state.scene.phase='running';state.scene.robots[0].phase='failed';
 const actions:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(url);
  if(init?.method==='POST'&&/\/scene\/(stop|start)$/.test(path)){
   const action=path.split('/').at(-1)!;actions.push(action);state.scene.phase=action==='stop'?'stopped':'running';
   return {ok:true,json:async()=>({id:'operation',state:'completed'})};
  }
  return {ok:true,json:async()=>path.endsWith('/status')?state:path.endsWith('/catalog')?catalog:path.endsWith('/project')?workspace:path.includes('/project/scenes/')?sceneDocument:{id:'operation',state:'completed'}};
 }));
 await openProjectLink();
 const restart=await screen.findByRole('button',{name:'重新启动场景'});
 await waitFor(()=>expect(restart).toBeEnabled());fireEvent.click(restart);
 await waitFor(()=>expect(actions).toEqual(['stop','start']));
});

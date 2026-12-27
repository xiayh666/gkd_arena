import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "../../fixtures/render";
import SceneViewport from "@/scene/SceneViewport";
import type {LiveView, SimulationFrame} from "@/simulation/runtime";
const state = vi.hoisted(() => ({
  view: null as any,
  select: null as any,
  commit: null as any,
  noWebGL: false,
}));
vi.mock("@/scene/scene-view", () => ({
  SceneView: class {
    sync = vi.fn();
    setWorld = vi.fn();
    setPartFaults = vi.fn();
    focus = vi.fn();
    mode = vi.fn();
    preserveEditorCamera = vi.fn(() => vi.fn());
    follow = vi.fn();
    displayFrame = vi.fn();
    dispose = vi.fn();
    top = vi.fn();
    reset = vi.fn();
    cancelDrag = vi.fn();
    constructor(_host: HTMLElement, select: unknown, commit: unknown) {
      if (state.noWebGL) throw new Error("WebGL unavailable");
      state.view = this;
      state.select = select;
      state.commit = commit;
    }
  },
}));
afterEach(() => {
  cleanup();
  state.noWebGL = false;
  vi.clearAllMocks();
});
test("reports readiness only after the fallback plan exists when WebGL is unavailable", () => {
  state.noWebGL = true;
  const ready = vi.fn(() => {
    expect(screen.getByRole('img', {name:'场景平面图'})).toBeInTheDocument();
  });
  render(<SceneViewport instances={[]} selected={null} disabled={false}
    onSelect={vi.fn()} onChange={vi.fn()} onReady={ready}/>);
  expect(ready).toHaveBeenCalledOnce();
});

// 视口只转交位姿与选择，更新草稿不会重建GPU环境，卸载必须释放资源。
test("viewport forwards transforms to current callbacks and disposes on exit", () => {
  const first = vi.fn(),
    next = vi.fn(),
    select = vi.fn();
  const instances = [
    {
      id: "robot",
      template: "fixture",
      translation_m: [0, 0, 0] as [number, number, number],
      yaw_rad: 0,
      programs: null,
    },
  ];
  const { rerender, unmount } = render(
    <SceneViewport
      instances={instances}
      selected={null}
      disabled={false}
      onSelect={select}
      onChange={first}
    />,
  );
  const view = state.view;
  state.select("robot");
  expect(select).toHaveBeenCalledWith("robot");
  rerender(
    <SceneViewport
      instances={instances}
      selected="robot"
      partNames={["elbow-mesh"]}
      disabled={true}
      onSelect={select}
      onChange={next}
    />,
  );
  expect(state.view).toBe(view);
  expect(view.sync).toHaveBeenLastCalledWith(instances, "robot", true, undefined, undefined, ["elbow-mesh"]);
  const pose = { translation_m: [1, 2, 3], yaw_rad: 0.5 };
  state.commit("robot", pose);
  expect(next).toHaveBeenCalledWith("robot", pose);
  expect(first).not.toHaveBeenCalled();
  unmount();
  expect(view.dispose).toHaveBeenCalledOnce();
});
test("part faults and selection share the viewport without floating status buttons", () => {
  const props = {
    instances:[{id:"robot", template:"fixture", translation_m:[0,0,0] as [number,number,number],
      yaw_rad:0, programs:null}],
    selected:"robot", disabled:true, onSelect:vi.fn(), onChange:vi.fn(),
  };
  const parts = [{robot:"robot", motor:"elbow", meshes:["elbow-mesh"]}];
  const {rerender} = render(<SceneViewport {...props} faultParts={parts} partNames={parts[0].meshes}/>);
  const view = state.view;
  expect(view.setPartFaults).toHaveBeenLastCalledWith(parts);
  expect(screen.getByLabelText("三维场景视口").querySelector("button")).toBeNull();
  state.select("robot", "elbow");
  expect(props.onSelect).toHaveBeenCalledWith("robot", "elbow");
  rerender(<SceneViewport {...props}/>);
  expect(state.view).toBe(view);
  expect(view.setPartFaults).toHaveBeenLastCalledWith([]);
});

// Material工具按钮与快捷键驱动同一个视口控制器；输入框不应触发场景快捷键。
test("toolbar and focused viewport shortcuts share editing controls", () => {
  render(
    <SceneViewport
      instances={[]}
      selected="robot"
      disabled={false}
      onSelect={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "旋转工具" }));
  expect(screen.getByRole("button", {name:"旋转工具"})).toHaveAttribute("aria-pressed","true");
  expect(state.view.mode).toHaveBeenLastCalledWith("rotate", false);
  fireEvent.click(screen.getByLabelText("吸附"));
  expect(state.view.mode).toHaveBeenLastCalledWith("rotate", true);
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), { key: "w" });
  expect(state.view.mode).toHaveBeenLastCalledWith("translate", true);
  const scale = screen.getByRole("button", {name:"缩放工具"});
  expect(scale).toHaveAttribute("aria-keyshortcuts","R");
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), {key:"r", ctrlKey:true});
  expect(state.view.mode).toHaveBeenLastCalledWith("translate", true);
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), {key:"r"});
  expect(state.view.mode).toHaveBeenLastCalledWith("scale", true);
  expect(scale).toHaveAttribute("aria-pressed","true");
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), {key:"e"});
  expect(state.view.mode).toHaveBeenLastCalledWith("rotate", true);
  fireEvent.click(scale);
  expect(state.view.mode).toHaveBeenLastCalledWith("scale", true);
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), { key: "Escape" });
  expect(state.view.cancelDrag).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "顶视图" }));
  expect(state.view.top).toHaveBeenCalledOnce();
});

test("framing, looking down and resetting use distinct camera actions", () => {
  render(<SceneViewport instances={[]} selected={null} disabled={false} onSelect={vi.fn()} onChange={vi.fn()}/>);
  const view = state.view;
  view.focus.mockClear();
  expect(screen.getByRole("button",{name:"聚焦"})).toBeDisabled();
  const frame = screen.getByRole("button",{name:"显示全部对象"});
  const top = screen.getByRole("button",{name:"顶视图"});
  expect(frame).toHaveAttribute("aria-description","调整视野，显示全部对象和场地");
  expect(top).toHaveAttribute("aria-description","从正上方查看当前目标");
  expect(top).toHaveAttribute("aria-keyshortcuts","1");
  fireEvent.click(frame);
  expect(view.focus).toHaveBeenCalledExactlyOnceWith(true);
  expect(view.top).not.toHaveBeenCalled();
  fireEvent.click(top);
  expect(view.top).toHaveBeenCalledOnce();
  expect(view.focus).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), {key:"0"});
  expect(view.reset).toHaveBeenCalledOnce();
});

test("camera reset and framing all disengage follow without showing edit tools or live text", () => {
  const simulation = {subscribe:vi.fn(() => vi.fn())};
  render(<SceneViewport instances={[{id:"robot", template:"fixture", translation_m:[0,0,0], yaw_rad:0, programs:null}]}
    simulation={simulation} selected="robot" disabled onSelect={vi.fn()} onChange={vi.fn()}/>);
  const follow = screen.getByRole("button",{name:"跟随"});
  expect(follow).toHaveAttribute("aria-pressed","true");
  expect(screen.queryByRole("button",{name:"移动工具"})).toBeNull();
  expect(screen.queryByRole("button",{name:"缩放工具"})).toBeNull();
  state.view.mode.mockClear();
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), {key:"r"});
  expect(state.view.mode).not.toHaveBeenCalled();
  const toolbar = screen.getByRole("toolbar",{name:"场景工具"});
  expect(toolbar).not.toHaveTextContent(/XYZ|待解锁|电控/);
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), {key:"0"});
  expect(follow).toHaveAttribute("aria-pressed","false");
  expect(state.view.follow).toHaveBeenLastCalledWith(undefined);
  fireEvent.click(follow);
  expect(state.view.follow).toHaveBeenLastCalledWith("robot");
  fireEvent.click(screen.getByRole("button",{name:"显示全部对象"}));
  expect(follow).toHaveAttribute("aria-pressed","false");
  expect(state.view.focus).toHaveBeenLastCalledWith(true);
});

test("captures before the first frame and restores only when the session ends", () => {
  const props = {
    instances: [{id:"robot", template:"fixture", translation_m:[0,0,0] as [number,number,number],
      yaw_rad:0, programs:null}],
    selected:"robot", onSelect:vi.fn(), onChange:vi.fn(),
  };
  const {rerender} = render(<SceneViewport {...props} disabled={false}/>);
  const view = state.view;
  const events:string[] = [];
  view.preserveEditorCamera.mockImplementation(() => {
    events.push("capture");
    return () => events.push("restore");
  });
  view.displayFrame.mockImplementation((frame?: SimulationFrame) => {
    events.push(frame ? "frame" : "clear");
  });
  view.follow.mockImplementation((id?:string) => { if (id) events.push("follow"); });
  let show!: (frame:SimulationFrame) => void;
  const frame = {ms:0, paused:false, contacts:0, poses:[]};
  const simulation:LiveView = {
    subscribe(fn) {
      events.push("subscribe");
      show = fn;
      fn(frame);
      return () => { events.push("unsubscribe"); };
    },
  };
  rerender(<SceneViewport {...props} disabled simulation={simulation}/>);
  expect(events).toEqual(["capture", "subscribe", "frame", "follow"]);
  show({...frame, paused:true});
  rerender(<SceneViewport {...props} disabled simulation={simulation}/>);
  fireEvent.click(screen.getByRole("button", {name:"顶视图"}));
  show(frame);
  expect(events).toEqual(["capture", "subscribe", "frame", "follow", "frame", "frame"]);
  rerender(<SceneViewport {...props} disabled={false}/>);
  expect(events.slice(-3)).toEqual(["unsubscribe", "clear", "restore"]);
  expect(view.preserveEditorCamera).toHaveBeenCalledOnce();
});

test("a cancelled or failed startup restores its own camera even before the first frame", () => {
  const props = {
    instances: [{id:"robot", template:"fixture", translation_m:[0,0,0] as [number,number,number],
      yaw_rad:0, programs:null}],
    selected:"robot", onSelect:vi.fn(), onChange:vi.fn(),
  };
  const {rerender} = render(<SceneViewport {...props} disabled={false}/>);
  const view = state.view;
  const first = vi.fn(), second = vi.fn();
  view.preserveEditorCamera.mockReturnValueOnce(first).mockReturnValueOnce(second);
  for (const restore of [first, second]) {
    const remove = vi.fn();
    rerender(<SceneViewport {...props} disabled simulation={{subscribe:() => remove}}/>);
    expect(restore).not.toHaveBeenCalled();
    expect(view.follow).toHaveBeenLastCalledWith("robot");
    rerender(<SceneViewport {...props} disabled={false}/>);
    expect(remove).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();
  }
  expect(first).toHaveBeenCalledOnce();
  expect(view.preserveEditorCamera).toHaveBeenCalledTimes(2);
});

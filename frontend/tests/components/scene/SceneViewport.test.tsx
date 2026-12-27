import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "../../fixtures/render";
import SceneViewport from "@/scene/SceneViewport";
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
  fireEvent.keyDown(screen.getByLabelText("三维场景视口"), { key: "Escape" });
  expect(state.view.cancelDrag).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "顶视图" }));
  expect(state.view.top).toHaveBeenCalledOnce();
});

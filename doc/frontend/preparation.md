# 准备条件与工作空间入口

准备计划适用于有多个前置条件、需要等待外部事件或需要先挂载再显示的操作。单次查询、表单提交、持续订阅、版本保存和遥控租约各有自己的入口，见 doc/frontend/effect.md。

## 无界面执行

frontend/src/core/preparation.ts 使用 Effect。执行计划可以组合带作用域的任务，也可以接收同步回调和 Promise。它可以在浏览器、Worker 或测试进程中运行，不依赖 React、DOM、具体模型或下载协议。

业务声明目标及其前置条件。执行器从目标选择所需步骤，可同时进行的步骤并行启动，同一个依赖对象在一次执行内只运行一次。执行失败或调用者取消时，其余步骤收到取消信号。下一次调用重新准备，文件缓存由资源库管理。

| 接口 | 用途 |
| --- | --- |
| task(effect) | 声明已有的 Effect，支持在作用域内取得并持有资源 |
| afterTask(dependencies, build) | 用前置条件的结果构造下一个 Effect |
| resolve(target) | 返回可组合的 Effect，使用调用者的作用域 |
| resource(run) | 接入同步操作、异步加载、任务或钩子。回调收到 AbortSignal |
| after(dependencies, run) | 等待指定的前置步骤，按声明顺序把结果传给回调 |
| when(check, subscribe) | 先检查状态，尚未满足时订阅变化。满足或取消时解除订阅 |
| prepare(target, signal) | 以 Promise 形式执行一次，返回结果前关闭作用域，适合返回纯数据 |

例如，生成一份报告需要计算结果、导出开关和一个校验钩子。界面可以是按钮、命令行或自动化任务。

```ts
const result = resource(signal => job.result(signal))
const enabled = when(() => settings.exportEnabled, cb => settings.subscribe(cb))
const checked = after([result], (signal, value) => validateReport(value, signal))
const report = after([checked, enabled], (_, value) => formatReport(value))

const controller = new AbortController()
const text = await prepare(report, controller.signal)
```

若要持有资源直到使用结束，把业务操作和 resolve 放进同一个作用域。示例中的 connect 返回带 close 方法的连接，read 返回 Promise。

```ts
const connection = task(Effect.acquireRelease(
  fromPromise(signal => connect(signal)),
  handle => Effect.sync(() => handle.close())
))
const useConnection = Effect.scoped(Effect.gen(function*() {
  const handle = yield* resolve(connection)
  return yield* fromPromise(signal => handle.read(signal))
}))
```

when 在第一次满足条件时完成。持续授权、设备租约和安全联锁必须在使用期间另行检查。取消可以阻止新的步骤开始。已经发出的请求需要将 signal 传到底层才能停止，已经发生的写操作不会自动撤回。执行器不会自动重试写入或硬件指令。

## 组合应用服务与就绪条件

Resource<T, R> 中的 T 是结果，R 是任务需要的服务。task 和 afterTask 把前置步骤所需的服务传递给最终计划。resolve 交给调用方的作用域执行。prepare 用于无需额外服务、用完即可释放的步骤。

projects/open.ts 的 openProject 接收项目请求、编辑器资源和就绪条件。以下计划同时等待首帧和一个独立开关。编辑器可以先挂载，两个条件全部通过后才展示。

```ts
const editor = resource(async () => (await import('./ProjectEditor')).default)
const plan = (id: string, firstFrame: Resource<void>) => {
  const permission = when(() => settings.enabled, notify => settings.subscribe(notify))
  const ready = afterTask([firstFrame, permission], () => Effect.void)
  return openProject({id, activeProjectId, prefix}, editor, ready)
}
```

调用方可以替换 editor 和 ready。frontend/tests/unit/application/workspace.test.ts 传入无界面消费者、手动首帧与开关，随后执行场景编辑、导出和释放。测试与页面共用项目读取和草稿恢复流程。

## 界面接入

frontend/src/core/activation.ts 的 activateIn 接收当前应用的 app.observe、准备计划和阶段回调，把首帧作为一个资源传给计划，用 Deferred 接收就绪通知。无需外部服务的调用方也可使用 activate。frontend/src/ui/usePreparedView.ts 将一次打开操作绑定到路由与组件寿命。业务计划给出 content 和 ready。content 满足后挂载真实组件，ready 满足后才进入并显示。首帧属于 ready，不能放进 content 的依赖，否则组件等待自己挂载后才能发出的事件。

frontend/src/ui/PreparedView.tsx 在等待期间保留真实布局尺寸，隐藏内容并禁用交互。下载对话框挂到独立的弹框层。点击卡片时目录保留到就绪，直接链接和刷新时保留请求地址并提供返回操作。相同目标进入后继续使用已挂载的组件。换目标或离开时，旧回调失效，作用域内取得的资源按相反顺序释放。其余任务入口见 doc/frontend/effect.md。

| 入口 | 准备内容 | 显示条件 |
| --- | --- | --- |
| 项目 | 持有清单，并行取编辑器模块和项目资料，按账号与项目恢复该标签页草稿和原修订 | 场地和机器人模型准备好并绘制首帧。无法创建 WebGL 时等平面图挂载 |
| 机器人 | 读取装配版本和模型 | 预览首帧，或已确认没有关联模型 |
| 设备 | 读取型号和已关联的模型 | 预览首帧，或已取得无模型的型号资料 |

项目、机器人和设备的准备计划都将 downloads/library.ts 的 catalogVersion 放进 content 的依赖。它从当前环境取得 DownloadService 并登记释放操作。清单从点击卡片开始一直持有到取消或退出。目录仍可见时，已进入准备阶段的编辑器也不会混用新版清单。独立的避障实验通过 useScoped 持有同一资源。

进入项目不会切换共享运行环境。仿真程序预热与显示并行，启动、暂停和停止仍由仿真会话管理。首次进入时取消下载会结束本次准备，进入后的场景切换独立处理。

## 验证边界

GitHub Actions 从 frontend/tests/unit、frontend/tests/components 和 frontend/tests/integration 自动发现用例。执行器用例覆盖异步依赖、开关、钩子、取消和失败。集成用例通过可控首帧检查路由、项目作用域、草稿来源和画布复用。模拟的渲染信号无法替代真实浏览器、专用模型和硬件的验收。

浏览器首次下载缺少的资源时，下载服务检查持久存储权限。已授权则直接下载。跳过或拒绝授权后，同一标签页内刷新、切换项目和重试均可继续下载。重新打开 Arena 并下载资源时再次检查。也可在「设置 → 浏览器存储」中手动申请。

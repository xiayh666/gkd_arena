# Arena 的 Effect 应用层

主站和独立资源管理站使用 Effect 4.2.2。业务模块声明目标、所需能力与结果类型，运行时负责组合、等待、中断和释放。React、MUI、FlexLayout 继续负责布局、交互和显示。下文主站源码路径相对于 frontend/src。

## 从哪里读起

| 层次 | 职责 | 例子 |
| --- | --- | --- |
| core | 只依赖 Effect 和本层的通用能力 | 准备依赖图、作用域、互斥、采样、修订管理、文件共享 |
| application | 装配工作空间传输，组织跨业务流程 | workspace 提供浏览器实现，operations 读目录与跟踪作业，workbench 管理目录、运行状态和命令 |
| 业务模块 | 定义数据契约、命令前置条件、领域状态及确认规则 | accounts/session、scene/editor、simulation/project、navigation/tuning-session、vehicle/monitor |
| ui 和各业务的 React 组件 | 绑定生命周期、订阅快照、发送意图、显示结果 | useService、useQuery、useCommand、useRevision、useScoped、usePreparedView |

沿着两条入口可以看到这些职责如何组合。

- site.tsx 读取文档内的会话并启动账号服务。accounts/session.ts 通过 SessionServices 获取读会话、监听事件、清理和导航的能力。授权后才动态加载 accounts/Workspace.tsx。已进入工作空间的用户切换身份、退出或权限被撤销时，先撤下原工作空间，再请求新文档。
- ui/useWorkbench.ts 为工作台提供 WorkspaceTransport 和 WorkbenchHost。application/workbench.ts 用 SubscriptionRef 发布一致的快照，FiberHandle 管理目录、状态与命令。托管站恢复连接可以重读失败的目录。桌面模式单独轮询运行服务。

这两个长期服务通过 Context.Service 声明依赖，Layer 提供实现。ui/useService.ts 在组件提交挂载后创建 ManagedRuntime，卸载时取消订阅并释放该实例。短期任务直接组合为 Effect，和页面同寿命的连接或 Worker 可以通过 useScoped 持有。

## 根据业务语义选择入口

| 需求 | 入口 | 执行规则 |
| --- | --- | --- |
| 多个前置条件 | core/preparation.ts | 先检查循环，再并行执行独立步骤。一次执行内共享同一依赖 |
| 挂载后等待首帧 | core/activation.ts、ui/usePreparedView.ts | 内容可挂载时先铺好真实界面，就绪后展示同一棵组件树 |
| 随选择变化的查询 | ui/useQuery.ts | 切换身份立即隔离旧值，同一查询刷新可保留已有数据。已确认的本地更新会终止旧读取 |
| 明确提交一次 | ui/useCommand.ts、core/TaskSlot.ts | 同步占位，阻止重复提交。允许相互取代的查询可显式选 latest |
| 跟踪后端作业 | application/operations.ts | 只提交一次，后续只读取原操作编号。作业编号变化或状态异常会失败 |
| 带版本的草稿 | ui/useRevision.ts、core/revisions.ts、core/DraftWriter.ts | 保留编辑时的基准修订，串行保存，冲突时暂停，提交期间的新输入不被迟到回执覆盖 |
| 高频修改绝对设置 | core/latestWrites.ts | 当前写入完成后仅提交最后一个等待值。失败清空队列。启停、移动、增量指令不适用 |
| 低频反馈 | core/sampling.ts | 每次读取和解析有时限，上一次结束后再等待下一次。业务决定反馈失效时的行为 |
| 资源与订阅 | core/lifetime.ts、ui/useScoped.ts | 取得后立即登记释放动作，退出时按相反顺序释放 |
| 文件、模型和下载 | core/files.ts、core/indexeddb.ts、core/ViewResources.ts、core/browserDownload.ts | 合并相同读取，最后一名读者离开后取消。写入事务提交后才公布结果，临时 URL 用完释放 |

## 一次打开项目的过程

1. projects/ProjectWorkspace.tsx 声明要持有的资源清单、编辑器模块、场景资料和首帧。卡片、直达链接与刷新共用这个计划。
2. scene/scene-source.ts 读取项目，选择场景，按账号和项目恢复本标签页草稿。草稿保留它原来的基准修订。装配、程序和设备的跨刷新草稿也按账号区分，旧的无归属键留给本地编辑器。
3. core/activation.ts 在内容就绪时请求挂载。ui/PreparedView.tsx 保留尺寸并禁止提前交互。缺失的受管资源由下载面板取得用户同意。
4. scene/scene-view.ts 跟踪当前场地和实例。场景绘制首帧后通知框架。无法创建 WebGL 时等待平面图挂载。仿真程序在后台预热，编辑器可以独立使用。
5. 框架展示已挂载的组件。清单在准备和使用期间保持稳定。若同一账号收到新版清单，最后一个使用者退出后才换到已校验的新版本。源模型按摘要复用，实时网格跟随源模型和渲染模式。
6. simulation/project.ts 管理预热、运行和退出。预热的 Worker 只交给一个运行实例。停止后再创建独立实例。运行或暂停时切页要先停止，刷新通过页面退出事件清理。

更多依赖图、开关和钩子的示例见 doc/frontend/preparation.md。

## 给工作空间加一项读取

在业务仓库中组合带依赖的 Effect。core/http.ts 的 exchange 返回 unknown。application/contracts.ts 和各业务的契约用 Schema.is 校验输入，保留服务端扩展字段，便于编辑后原样写回。api.ts 保存共享类型与常量。下例读取当前项目选中的场景。

```ts
import * as Effect from 'effect/Effect'
import {projectResponse} from '../application/contracts'
import {workspaceTask} from '../application/workspace'
import {exchange, WorkspaceTransport} from '../core/http'
import {run} from '../core/tasks'

const selected = exchange('project').pipe(
  Effect.flatMap(projectResponse),
  Effect.map(project => project.loaded_scene),
)
const live = workspaceTask(selected)
const fixture = Effect.provideService(selected, WorkspaceTransport, {
  send: async () => Response.json({
    id: 'demo', loaded_scene: 'practice', loaded_revision: 'r1',
    scenes: [{key: 'practice', id: 'practice', robot_count: 0, revision: 'r1'}],
    templates: [],
  }),
})
const scene = await run(fixture)
```

组件用 useQuery 接收 live。查询键包含会改变结果的账号、项目、对象或筛选项。更复杂的服务测试用 Layer.succeed 提供替身，最后释放 ManagedRuntime。示例见 frontend/tests/unit/application/workbench.test.ts 和 frontend/tests/unit/accounts/session.test.ts。

## 失败、取消和提交

- RequestError 保留 HTTP 状态和业务消息，TransportError 区分编码、传输、解码和超时，InvalidResponse 表示数据不符合约定。错误不附带原始响应体。领域内用 Effect 的错误通道处理预期失败，在页面边界统一提示。
- Promise 接口通过 fromPromise 获取 AbortSignal，直到响应体读取完成都保留该信号。可能抛错的同步步骤用 attempt。取消和卸载只结束当前等待，不能撤回远端已经接收的操作。
- 断线重连只恢复可安全重读的内容。保存、启停、遥控、示教和 Agent 更新均不自动重放。场景保存一旦得到有效回执，后续校验或启动失败也保留新修订。Agent 提交后断线需重新检查安装结果。
- 导航调参绑定定位会话、任务和参数版本。失焦与延迟保存共享一次提交。已接受的版本和规划器回显分别跟踪。遥控租约、按键状态和示教目标只属于当前对象，失焦、切换和离开时按各自规则清理。

## 运行边界与验收

独立站 services/resource-store/web 独立打包。src/transport.ts 提供只读 StoreTransport，src/contracts.ts 校验版本、分页、依赖与链接，src/repository.ts 组织快照、预览与后台刷新。刷新期间可以查看旧快照，失败的连接在重新确认前一直显示离线。

Worker 内的 MuJoCo 步进、电控 WebAssembly、WebGL 帧、输入采样和协议帧保留原有执行方式。Effect 管理启动、订阅、低频观测与退出。Rust、Go、Python 服务和原生电控沿用各自协议与执行环境。

frontend/tests/unit/application/boundaries.test.ts 检查主站静态依赖，覆盖通用层依赖方向、无界面业务服务与公开入口。功能验证分单元、组件和集成测试，独立站另有浏览器测试。GitHub Actions 的分组及专用环境要求见 tests/README.md。公开检查不验证私有模型、真机控制或物理效果。

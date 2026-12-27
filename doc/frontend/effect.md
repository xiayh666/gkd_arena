# Arena 的 Effect 应用层

主站和独立资源站各自用 Effect 4.2.2 组织应用。业务模块声明要执行的操作、依赖和结果。入口选择具体实现，并决定每项工作能持续多久。React、MUI 和 FlexLayout 保留现有交互与布局。以下主站路径相对于 frontend/src。

## 先看一次打开项目

1. site.tsx 从当前文档取得账号状态，用 accounts/browserSession.ts 组装浏览器能力。账号服务确认权限后，入口才动态导入 Workspace.tsx。桌面入口 main.tsx 直接装配本地环境。
2. 进入项目目录时，ui/useWorkbench.ts 借用 sharedWorkbench，开始读取目录。项目卡片、直达链接和刷新都使用 projects/open.ts 的 openProject。调用方传入编辑器模块和就绪条件，计划组合清单、场景资料和草稿恢复。
3. core/activation.ts 在内容就绪时先挂载编辑器。下载缺失文件需要用户确认。场地和机器人绘制首帧后展示同一棵组件树。WebGL 不可用时由平面图报告就绪。仿真程序可以并行预热。
4. scene/session.ts 管理场景命令、历史、草稿和修订。编辑器与目录共用工作台。设备型号保存后发布已确认的变更，工作台会保留比在途目录读取更新的回执。
5. simulation/project.ts 接手运行与退出。simulation/browserProject.ts 为当前项目登记离开检查。点击启动后立即生效，暂停仍需先停止。刷新触发页面退出处理。
6. 离开编辑器释放本次准备所持的清单和项目资源。最后一位使用者离开工作台后，目录刷新、状态轮询和连接监听一同停止。退出账号还会关闭整个授权工作区。

无界面贯穿用例见 frontend/tests/unit/application/workspace.test.ts。如何组合任意开关、任务和首帧见 doc/frontend/preparation.md。

## PROTO 目录的模型契约

机器人详情、PROTO 读写和模型选择允许省略单独的封面图 `visual.poster`。Heavy 1.0.6 和 1.0.7 的基础装配只提供三维模型，缩略图可按模型地址查找。若有封面字段，它必须是字符串。模型地址、三角形数量、向上轴和节点列表仍需校验。回归用例见 frontend/tests/unit/robots/repository.test.ts。

## 装配与生命周期

| 范围 | 入口 | 拥有的能力 |
| --- | --- | --- |
| 应用根 | core/application.ts 的 launch | 一个 ManagedRuntime、根环境、受管任务和可等待的关闭函数 |
| 托管站点 | accounts/browserSession.ts、accounts/session.ts | 账号网关、存储、通知、会话检查、资源连接和清单与封面预取 |
| 授权工作区 | Workspace.tsx、application/workspace.ts | 工作空间传输、下载库、模型原件、预览图、导航、编辑仲裁和变更通知 |
| 按需工作台 | application/workbench.ts | WorkbenchAccess 通过 RcRef 向页面和编辑器提供共享的目录、命令和连接状态 |
| 具体选择 | ui/useService.ts、ui/useScoped.ts | 当前项目、场景、设备、机器人或面板所需的服务和资源 |
| 独立资源站 | services/resource-store/web/src/application/store.ts | 独立运行时、只读目录、偏好、通知和剪贴板 |

服务用 Context.Service 声明接口，Layer 描述如何取得实现。挂载子服务时，Application.mount 将新增的服务合入父环境。每个子作用域单独拥有自己的任务。关闭时先中断并等待任务，再释放服务，父环境仍可供清理使用。React 只在提交挂载后启动服务。

账号服务通过 Sessions.authorized 同时约束工作区的取得和使用。退出操作由站点持有，因此可以等待发起退出的工作区完成清理。切换身份或撤权时先撤销访问、释放监听和在途操作，再关闭资源通道并请求新文档。即使页面跳转受阻，旧工作区也已停止。

application/workspace.ts 导出的 Platform 描述公共能力，WorkspaceServices 描述授权后增加的能力，Services 是二者的并集。桌面模式的 desktopLayer 额外启动本机库存读取。独立示教台使用 workspaceLayer，跳过库存扫描。访问资源中心或账号管理页无需启动工作台。

## 新业务如何接入

| 工作内容 | 接口和示例 | 约定 |
| --- | --- | --- |
| 查询数据 | core/query.ts、ui/useQuery.ts | 查询键覆盖所有会改变结果的条件。刷新保留最后确认值，确认本地更新后废弃更早的读取 |
| 准备并展示 | core/preparation.ts、core/activation.ts、ui/usePreparedView.ts | 组合准备依赖和就绪条件，持有资源直到取消或退出 |
| 提交命令 | core/TaskSlot.ts、ui/useCommand.ts | 默认互斥。允许取代的读取可选 latest。后端作业只提交一次，按原编号查询结果 |
| 订阅和释放 | core/lifetime.ts、ui/useScoped.ts、ui/useService.ts | 在取得资源时登记释放操作。选择切换后旧回调失效，包括从 A 切至 B 再切回 A |
| 状态和消息 | SubscriptionRef、ui/useService.ts 的 useSnapshot、core/notices.ts | 服务发布快照，按消息编号关闭通知，迟到的关闭事件不会跳过新消息 |
| 已确认变更 | core/changes.ts、application/catalog.ts、vehicle/updates.ts | PubSub 按作用域分发变更。订阅者离开后不再接收，新订阅者读取当前目录 |
| 编辑与冲突 | core/revisions.ts、core/DraftWriter.ts、ui/useRevision.ts | 草稿记录账号和原始修订。串行保存，冲突时暂停，保留提交期间新增的输入 |
| 共享修订 | robots/editing.ts、devices/editing.ts | 程序与装配共享写锁，仅依据本工作区另一部分的确认回执推进版本。型号新建和编辑共用参数规则 |
| 采样与调参 | core/sampling.ts、core/latestWrites.ts | 低频读之间保留间隔，超时由业务处理。绝对设置可以只保留最后一个待写值 |
| 文件和模型 | core/files.ts、core/indexeddb.ts、downloads/loadModel.ts、models/previews.ts | 共享在途读取。最后一位读者离开时取消传输。首次读取模型时并行加载 models/gltf.ts 和模型字节。工作区关闭时清除预览图，释放模型原件和迟到的解析结果 |

业务仓库把输入当作 unknown，用 core/contract.ts 和 Effect Schema 校验。校验保留扩展字段，便于读回后编辑。以下读取只依赖 WorkspaceTransport。

```ts
import * as Effect from 'effect/Effect'
import {projectResponse} from '../application/contracts'
import {exchange} from '../core/http'

export const selectedScene = exchange('project').pipe(
  Effect.flatMap(projectResponse),
  Effect.map(project => project.loaded_scene),
)
```

组件可直接调用 useQuery(key, () => selectedScene)。无界面调用方可以提供另一套 Layer。下面的测试沿用 frontend/tests/fixtures/application.ts 的宿主。

```ts
const root = await startApplication(Layer.succeed(WorkspaceTransport, {
  send: async () => Response.json(workspace),
}))
try {
  expect(await value(root.app, selectedScene)).toBe(workspace.loaded_scene)
} finally {
  await root.close()
}
```

有持续状态的业务用 Layer 封装。服务在作用域中取得端口，用 SubscriptionRef 发布 changes 和 snapshot，并公开返回 Effect 的命令。React 绑定通过 useService 订阅，向 dispatch 提交内部已处理失败的命令，需要结果时用 execute 取得 Exit。read 读取已装配服务，access 仅用于必须同步完成的读取。外部事件源可以使用 observe 或 consume，返回的函数可提前结束本次任务。

## 失败和恢复

- RequestError 保留 HTTP 状态和业务消息，TransportError 区分编码、传输、解码和超时，InvalidResponse 表示响应不符合契约。把可预期的失败放进错误通道。宿主单独接收未处理的代码异常。
- Promise 接口通过 fromPromise 接入 AbortSignal。同步操作可能抛错时使用 attempt。取消只结束当前等待，无法撤回远端已经接受的操作。
- 恢复连接后可以重读目录。保存、启停、遥控、示教和升级命令均不自动重放。场景保存收到有效回执后，即使后续检查失败，也保留新修订。
- 车载 Agent 升级区分传输、已提交、待确认和已验证。提交后断线只允许重新核对运行版本。导航调参绑定定位会话、任务和参数版本。遥控租约与示教目标只属于当前对象。

## 运行与验收范围

独立资源站的 application/catalog.ts 组合只读传输和查询策略，application/query.ts 管理延迟、手动请求和可见时刷新。预览资源跟随选择释放。该站点可以单独构建和运行。

Worker 内的 MuJoCo 步进、电控 WebAssembly、WebGL 渲染、输入采样和协议帧保持原有执行方式。Effect 负责其外层启动、订阅、命令和退出。Rust、Go、Python 服务和原生电控保留各自协议与执行环境。

frontend/tests/unit/application/boundaries.test.ts 检查运行时依赖方向、公开入口、工作区目录的延迟加载、运行时创建位置和视图的 I/O 边界。单元、组件、集成和独立站浏览器用例由 GitHub Actions 执行。分组见 tests/README.md。公开检查不验证生产账号、私有模型、真机控制或物理效果。

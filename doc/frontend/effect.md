# Arena 的 Effect 应用层

主站和独立资源管理站使用 Effect 4.2.2。界面仍由 React、MUI 和 FlexLayout 构建。Effect 负责决定何时执行、如何组合、谁可以取消，以及何时释放。业务模块提供数据类型、就绪条件和实际操作。

## 一次打开项目的路径

1. projects/ProjectWorkspace.tsx 声明编辑器模块、场景资料和首帧。直接链接、刷新和点击卡片进入相同流程。
2. scene/scene-source.ts 读取指定项目，选择场景，再恢复当前标签页的草稿。项目资料可以与编辑器模块并行读取。相同依赖在一次尝试中只计算一次。
3. core/activation.ts 收到内容后请求挂载。ui/PreparedView.tsx 保留实际尺寸，在准备完成前禁止交互。资源缺失时由下载对话框取得用户同意。
4. scene/scene-view.ts 只追踪当前场地和实例。首帧完成后通知框架。若 WebGL 不可用，SceneViewport 等平面图挂载后再报告。仿真程序在后台预热，用户仍可单独编辑场景。
5. 框架发布同一棵组件树。切换目标、离开页面或取消准备会关闭对应作用域。取消一名读者不影响其他读者共用的模型。

定义新目标、开关或钩子的代码示例见 doc/frontend/preparation.md。

## 按行为选入口

以下主站路径相对于 frontend/src。

| 需求 | 入口 | 生命周期 |
| --- | --- | --- |
| 有前置条件的任务 | core/preparation.ts | 校验依赖图，独立步骤并行，失败时取消其他步骤 |
| 需要挂载后才知道是否就绪 | core/activation.ts、ui/usePreparedView.ts | 内容先挂载，所有条件达成后发布，离开时释放 |
| 工作空间请求 | core/http.ts、api.ts | 通过 WorkspaceTransport 注入传输，保留响应状态和错误消息 |
| 单次写入或仅采纳最新查询 | core/TaskSlot.ts、ui/useTaskSlot.ts | 默认互斥，latest 取消旧查询，卸载后丢弃迟到的结果 |
| 等待后端作业 | core/workbench.ts | 提交一次，轮询固定操作编号，切换编号会失败 |
| 保存草稿 | core/DraftWriter.ts | 合并延迟写入，已提交的请求等待确认，离开时再用新版本号保存最后一次编辑 |
| 低频观测 | core/sampling.ts | 上次读取结束后再等待下一次，超时与中断分开处理 |
| 事件监听与资源持有 | core/lifetime.ts、control/lease.ts | 作用域结束时释放，迟到的租约也要归还 |
| 文件与模型 | core/files.ts、core/indexeddb.ts、core/ViewResources.ts | 同键合并，事务提交后发布，撤下的模型不再阻塞首帧 |

## 新增工作空间任务

返回带有依赖声明的 Effect，调用方可以组合多个操作再执行。下例用同一任务接入正式传输和单元测试。

```ts
import * as Effect from 'effect/Effect'
import {workspaceTask, type Workspace} from '../api'
import {exchange, WorkspaceTransport} from '../core/http'
import {run} from '../core/tasks'

const selected = Effect.map(exchange<Workspace>('project'), p => p.loaded_scene)
const live = workspaceTask(selected)
const fixture = Effect.provideService(selected, WorkspaceTransport, {
  send: async () => Response.json({loaded_scene: 'demo'})
})

const value = await run(fixture)
```

在 React 里用 useTaskSlot 接收 live，或在 useEffect 中返回 observe 的清理函数。已有 Promise 接口用 fromPromise 接入，向底层传递 AbortSignal，读取响应体时也要保留信号。同步解析可能抛错时用 attempt。具备关闭操作的对象用 Effect.acquireRelease 注册，配合 Effect.scoped 或上层任务作用域。需要在卸载后等待提交确认的写入由 DraftWriter 持有。

## 边界

- 登录态改变后，受保护的工作空间以文档为界销毁。跨账号不共享浏览器缓存。主站托管模型和程序沿用授权资源通道。
- 可重置的只读传输允许按现有规则切换通道。上传、保存、启停、遥控和 Agent 更新不会因断线自动重放。取消等待无法撤销已送达服务器的操作。遥控失焦仍释放租约。
- Worker 内的 MuJoCo 步进、电控 WebAssembly、WebGL 帧、输入采样和协议帧保留原有执行方式。Effect 管理启动、订阅、低频监测与退出。Rust、Go 和 Python 服务继续按现有契约工作。
- services/resource-store/web 独立打包。src/transport.ts 提供只读 StoreTransport，src/repository.ts 管理版本快照、分页和后台刷新。切换查询或版本释放先前读取，后台刷新不会并发叠加。
- 主站的单元、组件、集成测试和独立资源管理站的单元、浏览器测试由 GitHub Actions 执行。目录见 tests/README.md。公开用例不使用私有模型或真机。

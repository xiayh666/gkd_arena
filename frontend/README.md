# GKD Arena 前端

## 代码入口

src 顶层保留应用入口、API 类型、主题和全局样式。按功能定位实现与测试，详细约定见 tests/README.md（仓库根目录）。

| 要找的功能 | frontend/src 下的目录 |
| --- | --- |
| Effect 任务、依赖、作用域、互斥提交、自动保存和共享读取 | core |
| 工作区装配、共享工作台、路由权限、目录变更、作业和跨业务契约 | application |
| 项目工作空间、编辑器和布局 | projects |
| 场景对象、视口、历史和草稿 | scene |
| 浏览器物理引擎、会话与资源预热 | simulation |
| 机器人、装配和程序编辑 | robots |
| 电机、传感器和型号库 | devices |
| 遥控器、示教执行和导航 | control、teaching、navigation |
| 车载 NUC、Agent 更新和 CAN 调试 | vehicle |
| 账号、资源下载和缓存 | accounts、downloads |
| 共享模型与渲染工具 | models |
| 服务、查询、命令、草稿和准备计划的 React 绑定及共用控件 | ui |
| 旧桌面环境兼容 | desktop |

测试分为 tests/unit、tests/components、tests/integration 和 tests/browser。前三组由 GitHub Actions 分别执行。浏览器检查按场景选用，生成资源和报告的脚本在 scripts。

## 应用生命周期

主站以 Effect 4.2.2 组织应用逻辑。src/core/application.ts 从入口 Layer 启动一个运行时。托管站点由 site.tsx 检查会话，授权后动态加载 Workspace.tsx。桌面版由 main.tsx 装配本地实现。src/application/workspace.ts 列出平台与工作区服务。进入需要目录的页面后，页面和编辑器借用同一工作台，最后一位使用者离开时停止轮询。

业务层声明依赖，React 通过 ui/useService.ts、ui/useQuery.ts 和 ui/useCommand.ts 订阅状态或发出命令。组件只持有当前选择。工作区关闭时，连接、模型、预览图、订阅和在途任务由各自的作用域释放。无界面接入与失败恢复见 doc/frontend/effect.md。

## 打开工作空间内容

项目、机器人和设备卡片在准备期间保留目录。项目先读取场景，缺少资源时弹出下载确认，首帧就绪后显示同一个编辑器。直接打开项目链接或刷新也要等首帧。启动仿真所需的程序并行预热。

projects/open.ts 用 core/preparation.ts 声明目标和依赖，界面通过 ui/usePreparedView.ts 接收结果。返回纯数据可调用 prepare，需要持续持有资源时在作用域中调用 resolve。分层与示例见 doc/frontend/effect.md 和 doc/frontend/preparation.md。

## 开发与运行

React + TypeScript + Vite，组件使用 MUI，Material Design 风格。左侧导航依次为项目、机器人、设备。

日常在仓库根目录执行 `./start.sh`（或 `./arena up`）即可启动数据库、后端与前端，打开 http://127.0.0.1:15173 。已有服务会复用。关闭时执行 `./stop.sh`（或 `./arena down`），会先正常停止场景再关闭各项服务，保留数据库数据。

托管站点通过 `npm run build:site` 构建。项目和场景文档按项目 ID 读取。物理、虚拟 CAN 和电控在浏览器的 Worker 中运行。站点构建只引用 deploy/site/simulation.json 中的版本、大小及校验值。打开项目时通过与场地模型相同的资源通道准备程序，按账号缓存在 IndexedDB，停止后销毁本次运行状态。流程见 doc/ci.md。

在「项目」中选择场景，点击「启动仿真」。浏览器用 MuJoCo 计算物理状态，用 WebAssembly 运行电控核心和虚拟设备。用户电脑无需安装 Arena、Webots 或浏览器扩展。首次使用需要工作空间权限，并按提示下载场景和机器人资源。

- 当前站点支持 Heavy 1.0.6、1.0.7 和 Infantry 1.0.3 的指定装配。场景选择直接生效。仿真运行或暂停时，切换页面前先点「停止仿真」。刷新会结束仿真并释放控制，保留当前标签页的项目与场景选择。
- 「遥控器」和「示教执行」可以从项目顶栏分别打开。「视图」列出可打开的面板，勾选表示已打开。「调试」提供运行诊断、场景检查、电机与 CAN、车载 NUC。只跑网页仿真可跳过 NUC 配置。
- 真车调试需在目标 NUC 上安装 Arena Agent。在「设备 → NUC」登记设备，打开「机器人 → 组件」，在模块树中选「车载 NUC」绑定。SSH 密码按站点和账号明文保存在当前浏览器。仅在可信电脑上使用。

分别调试前先在仓库根目录启动后端。

```bash
python3 tools/database/local.py start
cargo build --offline -p arena-runtime
python3 tools/database/local.py run -- target/debug/arena-runtime --config configs/infantry-local.json
```

另一个终端：

```bash
cd frontend
npm ci
npm run dev
```

打开 Vite 提示的地址（默认 http://127.0.0.1:5173）。`/api` 代理到本机17900端口。

生产构建：

```bash
npm run build
```

构建后运行 Rust 服务，打开 http://127.0.0.1:17900/。Rust直接提供frontend/dist，不需要独立前端服务。部署到其他目录可用ARENA_WEB_DIST指定构建目录。

## 自动化测试

在 frontend 下，npm test 运行完整的 Vitest 测试。npm run test:unit、npm run test:components、npm run test:integration 分别执行单元、组件和集成用例。通过目录定位单个模块，例如 npm run test:unit -- tests/unit/vehicle。

## 本地运行服务与浏览器联调

项目页展示场景和当前电脑的启动、停止操作；机器人页展示定义版本、硬件组成与程序声明，程序操作位于项目里对应实例的属性；设备页通过后端内容目录API展示内置型号目录。已支持工程多场景、新建场景、实例增删、初始位姿和程序选择，保存与显式加载分离。机器人PROTO编辑与自定义电机型号管理已接入PostgreSQL；内置型号只读，可右键复制后编辑。

页面路由为`/projects`、`/projects/项目标识`、`/robots`、`/robots/定义标识与版本`、`/devices`和`/devices/型号名称`。生产部署需要Rust服务的SPA回退，反向代理不得把未知API改写成HTML。编辑器布局可拖拽调节、停靠，本地版按场景、站点版按项目保存布局；重置布局可恢复默认分区。

浏览器交互验证：运行预览服务后执行`node tests/browser/projects/docking-check.mjs`，默认连接15173端口和debug示例，不启动场景。


场景修改后依次执行“校验”“保存”，停止当前场景后执行“加载场景”，最后启动。保存不会替换当前运行配置；冲突会保留草稿，“放弃修改”读取最新保存版本。服务重启后先加载配置默认场景，需要重新选择并加载保存版本。保存数据在后端state-directory的editor子目录，原始工程文件保持不变。

`node tests/browser/scene/scene-editor-check.mjs`需预先启动独立测试runtime（17901，场景editor-test，单个sleep程序机器人fixture）以及Vite（15173）；脚本会编辑并启动/停止该测试场景，不得指向实际控制配置。


场景视图支持点选、XYZ移动和绕Z旋转；W/E切换工具，F聚焦，1俯视，0重置，Escape取消当前拖动。右键环绕、中键平移、滚轮缩放；吸附为0.1米与15度。当前显示机器人代理外形，编辑初始位姿并复用保存、加载流程，不代表实时仿真。`node tests/browser/scene/viewport-check.mjs`使用独立17901的editor-test测试fixture及15173预览，修改测试场景的位姿并保存。

项目层级面板的“添加”和右键菜单支持选择当前机器人PROTO，以及箱体、球体、圆柱。物体右侧属性可编辑位姿、尺寸、颜色和固定状态；取消固定后设置质量。对象沿用场景保存、加载、启动链路，几何与碰撞体在Webots使用相同参数。`node tests/browser/scene/scene-content-check.mjs`通过fixture拦截场景写入验证添加与保存恢复，不启动仿真。机器人自身刚体物理属性编辑尚未实现。

设备与接口管理：机器人详情“接口”支持右键创建和删除，属性及绑定自动保存到选中PROTO；设备页支持自定义电机型号库。内置配置只读，需添加PROTO或复制型号后编辑。完整步骤与运行边界见[使用指南](../doc/interface-management/使用指南.md)。复验脚本为`node tests/browser/robots/interface-management-check.mjs`和`node tests/browser/devices/device-management-check.mjs`，两者均拦截正式写入。

障碍区域去噪实验入口 `/experiments/obstacles`：可调噪点密度并实时重新推演。运行条件、接口与耗时口径见 `doc/obstacle-map/live-simulation.md` 和 `performance.md`；需要现有Python/PyTorch、RoboNav实验模块及D2模型/证据文件。

电机管理：支持三维卡片、可停靠详情、三种CAN协议表单、自动保存、使用情况、不可变修订和右键采用历史修订。设备接口要求新版runtime（包含device-protocols与device-models/{name}/details），更新服务后刷新页面。数据来自SQL，布局和未同步草稿仍在浏览器本地。官方商品图片只在资料标签展示。

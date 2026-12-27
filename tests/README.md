# Arena 测试地图

按行为找测试。改电机反馈解码时看 frontend/tests/unit/vehicle，改更新按钮交互时看 frontend/tests/components/vehicle，改项目切换时看 frontend/tests/integration。所有路径从仓库根目录算起。

| 自动检查 | 源码 | 用例位置 | GitHub Actions 作业 |
| --- | --- | --- | --- |
| 测试发现和结果汇总 | tests/python/run.py | tests/python/ci | frontend |
| 应用依赖方向、入口、工作台与项目全流程 | frontend/src/core、application、site.tsx | frontend/tests/unit/application | frontend |
| 前端规则、数据转换、传输和缓存 | frontend/src/业务目录 | frontend/tests/unit/同名目录 | frontend |
| React 组件与 Hook | frontend/src/业务目录 | frontend/tests/components/同名目录 | frontend |
| 多面板流程、路由和仿真会话 | frontend/src | frontend/tests/integration | frontend |
| 数据库脚本、启动器、导航、模型、机器人、场地几何 | tools/模块名 | tests/python/同名目录 | tools |
| 左臂台架租约、现场确认、回读和 Go 与 Python 协议互通 | tools/heavy_terminal、services/arena-agent | tests/python/heavy_terminal、services/arena-agent/heavy*_test.go | tools、services |
| 安装器、站点打包与部署回退 | services/arena-agent、deploy/site | tests/python/agent、tests/python/site | services |
| NUC 证书请求、浏览器签发、接入、换证与单机授权 | frontend/src/vehicle/enrollment、services/arena-agent/lan.py | frontend/tests/unit/vehicle/enrollment.test.ts、frontend/tests/components/vehicle/Enrollment.test.tsx、tests/python/agent/test_lan.py | frontend、services |
| NUC 快速接入、车端签发与浏览器互通、一次性安装包和旧版放行 | frontend/src/vehicle/enrollment、services/arena-agent/enroll.py、enroll.sh | frontend/tests/unit/vehicle/invitation.test.ts、setup.test.ts、frontend/tests/components/vehicle/QuickAccess.test.tsx、tests/python/agent/test_enroll.py、test_ssh_enroll.py | frontend、services |
| 车载程序索引、原子预置和私有资源路径 | deploy/site、services/arena-accounts | tests/python/site/test_program_manifest.py、services/arena-accounts/programs_test.go | services |
| 车载程序签发、独占传输、版本选择、回滚和现场解包 | services/arena-agent | program*_test.go、cmd/release/program_test.go | services |
| 车载程序清单、传输、变更核对和现场准备指令 | frontend/src/vehicle | frontend/tests/unit/vehicle/program*.test.ts、frontend/tests/components/vehicle/ProgramManager.test.tsx | frontend |
| 资源清单、下载器和回环服务 | deploy/resources、tools | tests/python/resources | resources |
| 账号、Agent 和资源服务 | services 下各 Go 模块 | 包内的 *_test.go | services、resources |
| 资源库网页的目录、查询、偏好和模型释放 | services/resource-store/web/src | services/resource-store/web/tests/unit | resources |
| 资源库网页的浏览器交互 | services/resource-store/web/src | services/resource-store/web/tests/library.spec.ts | resources |
| Rust 核心、配置、存储、运行时和 CLI | crates/各 crate | 模块内的 #[cfg(test)] 与各 crate 的 tests | backend |

## 新增用例

- 用最小输入复现一个行为。回归用例写出触发条件和可观察结果，覆盖失败后的状态、资源释放或数据保留。只在网络、时钟、Worker、设备等边界使用替身。
- 前端使用 模块名.test.ts 或 组件名.test.tsx。源码导入以 @/ 开头，测试数据放在 frontend/tests/fixtures，DOM 公共配置放在 frontend/tests/setup。每个测试单独创建可变数据，结束时释放渲染树、定时器和全局替身。
- Effect 任务在 frontend/tests/unit/core 内检查共享依赖、取消、资源释放和互斥。业务契约放在所属模块的目录。工作空间请求通过 WorkspaceTransport 提供内存替身，独立资源库通过 StoreTransport 注入只读响应。
- 无界面流程通过 frontend/tests/fixtures/application.ts 的 startApplication、mount 和 value 启动真实应用层，按需注入可控的 Layer。结束时等待 close。frontend/tests/unit/application/workspace.test.ts 串联准备、首帧、开关、编辑、导出和退出。取消、迟到结果和失败后是否重复提交都在服务层断言。
- 组件与集成测试从 frontend/tests/fixtures/render.tsx 获取 render 或 renderHook。每次渲染拥有独立应用。可用 overrides 替换具体服务。仿真切页、身份撤销与资源通道由 frontend/tests/integration 覆盖。
- frontend/tests/unit/application/boundaries.test.ts 通过 TypeScript 语法树检查运行时依赖。新引入 Effect、Context 或 Layer 的业务模块会自动纳入检查。动态入口和纯类型引用不计入静态依赖。公开入口不得提前载入授权工作区。组件通过应用宿主执行任务，网络和浏览器存储由端口提供。
- Python 使用 test_模块名.py，放在 tests/python/套件名 的直接下级。每个工具套件独占一个 Python 进程，自动导入对应的 tools/套件名。CI 中空套件和缺少依赖导致的跳过都会报错。
- Go 保留同包测试。会启动 Linux 子进程的 Agent 升级回退用例使用 integration 构建标签和临时目录。Rust 持久化用例连接 Actions 临时提供的 PostgreSQL。机器人运行时使用内存报文、匿名套接字、伪终端和临时网格测试，不接触实际设备。
- tests/python/ci 检查已提交的用例路径和汇总计数，避免文件放错目录后仍显示成功。

## 场景工作台回归用例

- 前端单元用例按业务分在 frontend/tests/unit 下。scene 覆盖变换、拖动与相机，simulation 覆盖姿态、遥控帧时效、日志和 Worker 兼容性，navigation 覆盖导航足迹和取消，application 覆盖设置与离开确认。
- frontend/tests/components 下的 scene、projects、ui、settings 和 control 目录分别检查属性与控制台、分级菜单、离开对话框、浏览器偏好和按键释放。
- frontend/tests/integration/App.test.tsx 验证主导航跨页面保持同一按钮和焦点。browserSimulation.test.ts 覆盖运行、暂停、停止、迟到响应、日志、故障和导航任务。私有 Worker 只在边界替换。
- crates/arena-runtime/tests/postgres_authoring.rs 在 Actions 的独立 PostgreSQL 实例库中检查场景变换升级，不需要真实项目库。

## 按范围定位失败

推送 main、refactor/effect 或向 main 提交拉取请求后，可在 Actions 运行摘要中查看前端各层与 Python 各套件的通过、失败和跳过数量。具体错误见对应作业的失败步骤。以下命令与 CI 使用同一套入口。

| 范围 | 命令 |
| --- | --- |
| 前端全部自动用例 | npm --prefix frontend test |
| 单元测试 | npm --prefix frontend run test:unit |
| 指定业务 | npm --prefix frontend run test:unit -- tests/unit/simulation |
| 组件和 Hook | npm --prefix frontend run test:components |
| 工作空间集成 | npm --prefix frontend run test:integration |
| Rust 运行时单元测试 | cargo test --locked -p arena-runtime -p arena-robot-runtime --lib |
| Python 工具 | python3 tests/python/run.py tools |
| Agent 安装器 | python3 tests/python/run.py agent |
| 站点打包和部署 | python3 tests/python/run.py site |
| 车载程序空索引样例 | python3 deploy/site/check_programs.py |
| 资源清单与下载器 | python3 tests/python/run.py resources |
| 单独运行一个 Python 套件 | python3 tests/python/run.py robots |

前端依赖由 frontend/package-lock.json 锁定。Python 工具依赖见 tools/preview/requirements.txt 和 tools/preview/requirements-cad.txt。资源作业把刚构建的 Resource Store 可执行文件路径传给 RESOURCE_STORE_BIN。独立构建方法见 deploy/resources/README.md。Python 按测试方法统计通过数，一个方法内的不同子用例可以分别产生失败记录。

NUC 签发互通用例在 Actions 的临时目录生成 P-256 请求，使用 Web Crypto 签发，再用 Python 和 OpenSSL 严格检查车辆私钥匹配、单地址 SAN 和签名链。需要 Python 3 和 OpenSSL。车端文件回退和访问名单测试使用隔离目录，替换 systemd 和网络调用。浏览器组件用例检查显式确认、密码清理和取消，均不读取开发者的浏览器配置或连接车辆。

## 需要专用环境的检查

services/arena-agent/program_integration_test.go 的 TestVehicleProgramLifecycle 使用临时签发密钥、合成归档、回环模拟 SSH 和独立的 Agent 进程。选定版本后重启进程并核对清单。现场准备在断网、只读根目录的临时 Docker 容器中运行，输出目录为禁用执行的 tmpfs。无需真实 SSH、车辆、包或私有配置。此测试只验证程序交接，不运行包内文件。

frontend/tests/browser 按业务保存浏览器脚本。它们可能要求独立运行服务、场景数据或浏览器，有些会修改项目和启动场景。沿用原调用方的工作目录和隔离条件，不由 Vitest 扫描。截图、报告和资源生成工具放在 frontend/scripts。

tests/private 保留与实测姿态和原始场地 STL 对照的两项检查。它们只读取已安装的数据，不随公开 CI 执行。对应算法在 tests/python/robots 和 tests/python/stage3 中使用合成输入验证。配齐两份资源后，可用 PYTHONPATH=tools/robots:tools/stage3 python3 -m unittest discover -s tests/private 单独比对。

crates/arena-robot-runtime/src/visual_batches/tests.rs 中两项完整网格比对带有 ignore 标记，需要另行安装旧版 Heavy 或 Infantry 的网格。装好对应资源后，可用 cargo test --locked -p arena-robot-runtime --lib visual_batches -- --ignored 运行。arena-runtime 的 installed_model_snapshots 还需要完整的前端模型资源。arena-webots 的编译依赖 Webots SDK，未纳入无 SDK 的作业。

自动检查通过不能证明真实控制器已上电或机构已运动。

## 设置与资源中心

- frontend/tests/unit/application/navigation.test.ts 和 settingsSearch.test.ts 覆盖权限、默认路径、搜索目标和资源标签。
- frontend/tests/components/settings 覆盖持久存储、键盘搜索与日志级别。frontend/tests/components/downloads 覆盖按需下载、移除确认、标签切换和主机安装器。
- frontend/tests/integration/App.test.tsx 与 Accounts.test.tsx 覆盖新旧路径、主导航焦点、清单等待和账号角色。services/arena-accounts/startup_test.go 校验入口和会话权限。

# Arena 构建、部署与回退

## 正式站

推送 main 或在 main 手动运行 Arena CI and delivery。GitHub 托管执行器并行检查前端、Rust、Python 工具、独立资源服务、账号网关、Arena Agent 和发布接收程序。全部成功后，deliver 打包，deploy 通过受限 SSH 通知 https://arena.xiayh.com.cn 的源站取用制品。在 Actions 和 Environments → production 可以查看记录。拉取请求和标签都不能部署正式站。标签继续发布独立的版本包。

站点包 arena-site-<提交号>.tar.gz 含托管网页、账号程序、Rust 服务、提交号、资源目录摘要及仿真版本清单。包在 GitHub 保留 14 天，任何人都可下载。包中不包含用户数据、实际模型、电控、导航程序、服务密码和个人密钥。资源库与独立 Resource Store 不随主站升级。CI 会构建和测试车载 Agent，不会向车辆发出升级或控制指令。

deliver 在 GitHub 内取上次成功的 main 制品并核对摘要。以该版本的网页、账号网关和 Rust 服务为参照，用 zstd 生成 arena-delta-<提交号>.patch。源站通过已安装的两个程序和首页的摘要确认基准版本，匹配时只下载差异。接收端先通过 GitHub API 验证增量包，再从部署目录读取白名单中的公开文件，重新计算基准摘要，还原当前发布包并核对完整内容的 SHA-256。基准文件、还原结果、提交或健康检查不符都会终止切换。

若上版制品已过期或现场版本不同，但两个程序仍与本次一致，使用 arena-web-<提交号>.tar.gz，只包含网页和校验清单。其余情况由源站从 GitHub 直取完整站点包。deploy 作业只查询选中制品的短期下载地址，用专用 SSH 的标准输入通知源站。GitHub 工作流令牌保留在执行器。下载限制域名、大小和时间，禁止重定向。大文件最多同时请求六段并逐段核对范围和长度。

只在直取遇到网络故障且尚未开始校验时允许用 SSH 补发增量包或网页包。双方均禁止通过 SSH 发送完整站点包。完整包直取失败时，现有版本继续运行，在 Actions 中重试发布。日志显示实际制品类型、传输字节数、耗时和最终提交号，不记录下载地址。

SSH 只经现有 Cloudflare 隧道的 /.well-known/arena-delivery 路径连接独立服务。发布密钥不能打开终端或转发端口。站点通过 GitHub 公共 API 核对仓库、工作流编号、推送事件、main 最新提交、测试结果、产物编号及 SHA-256。文件类型、路径、大小、资源及私有模块校验均通过后才开始替换。互斥锁避免并发升级。原生场景正在运行时禁止更换运行服务。

Compose 检查的是静态安装页，工作空间可能还在加载数据库并校验物理模型。重启 Rust 服务后，接收程序另外等待本机 `/api/v1/health` 返回 `arena-runtime` 和 `ok`，就绪后立即继续，最长等待 60 秒。超时则回退，恢复原版时也要检查就绪。只更新网页或账号服务不增加这一步。Actions 记录就绪时间和导致回退的阶段，不输出请求内容。接收程序独立于待发布应用，更新该脚本后需在服务器同步 `delivery/publish.py`。

带摘要的网页资源先安装，保留旧资源。只有二进制变化才会重启对应服务。Rust 程序由 Compose 重新挂载，同一网络命名空间内的代理和资源客户端会一起重建。PostgreSQL 和数据卷保持运行。账号服务更新会短暂中断网页连接。最后原子替换首页，探测源站、公开 HTTPS 页面、入口脚本和未登录访问限制。网页源代码中的 arena-revision 标记应与 Git 提交相同。

## 自动化测试

推送 main、refactor/effect 或向 main 提交合并请求时自动运行仓库测试，手动运行工作流也会执行。refactor/effect 只运行五组检查，不上传交付制品，不执行 deliver、deploy 或 release。测试失败会阻止打包与部署。测试数据和临时密钥在 GitHub 执行器上生成，无需生产环境密钥、用户账号、模型库或真实设备。

前端与 Python 测试按组写入 Actions 运行摘要。所有自动检查的路径和单独运行方法见 tests/README.md。deliver 等待 frontend、backend、tools、services、resources 五个作业全部成功。

- frontend 检查测试文件归属，按 Vitest 的 unit、components、integration 三个项目分步执行。单元测试默认使用 Node，组件和工作空间集成使用 jsdom。仿真用例替换 Worker 接口，检查预热、重复启动、切换会话和退出清理。测试源码也参加 TypeScript 类型检查。
- tools 使用独立 Python 环境执行数据库、启动器、导航、模型预览、机器人和场地工具测试。STEP 与 STL 使用临时几何体，跨圈和限位使用合成读数。tests/private 中的实测数据比对单独保留。
- services 使用 Go 竞态检查覆盖资源权限、签名验证、独占更新和中断清理。带 integration 构建标签的 TestManagedAgentLifecycle 在临时目录启动两个版本的 Agent 和回环模拟 SSH，检查激活、异常回退与重启保留。它不连接系统 SSH。
- TestVehicleProgramLifecycle 在临时目录签发、预置并安装合成归档，重启回环 Agent 核对版本，再通过断网容器检查现场准备权限和解包。测试不执行包内程序。
- services 使用 Python unittest 检查安装器迁移与恢复、安装包内容、网页发行清单、增量还原、下载范围和上线回滚。安装器测试把 systemd 调用替换为模拟对象。

### 车载程序预置

公开仓库的 deploy/site/vehicle-programs.example.json 是空样例。Actions 只检验样例并使用合成数据。实际索引、程序包、签名私钥和私有台架文件均不进入 Git 或 Actions 产物。

1. 在签发工作站用 Agent 签发工具的 `program-sign <key> <id> <arch> <version> <archive> <manifest>` 生成签名清单。为每个版本准备同名前缀的一对文件，例如 `control-1.2.3.json` 和 `control-1.2.3.tar.gz`。
2. 经管理连接把本次要保留的全部文件对送到服务器独立的私有暂存目录。不要复制私钥。将 stage-programs.py 与 check_programs.py 放在一起，在服务器执行 `python3 deploy/site/stage-programs.py <暂存目录>`。
3. 脚本按大小和 SHA-256 核对每个包，先写入摘要命名的包，最后原子替换 `~/services/arena/site/web/programs/index.json`。失败时旧索引仍生效。仅发布空索引时，暂存目录只放内容为 `{"schema":1,"releases":[]}` 的 index.json。空目录会被拒绝。

已有工作空间权限的站点管理员可经 arena-file 读取 `/programs/index.json` 和 `/programs/<id>-<arch>-<sha256>.tar.gz`。从索引撤下的包不再提供新下载，无需重新发布网页或重启服务。账号服务控制读取权限，车端 Agent 在安装前独立校验签名。

### 车载 Agent 发布

若要发布车载 Agent，先在签发工作站按 services/arena-agent/README.md 生成已签名的两个架构，再运行 `python3 deploy/site/stage-agents.py <发行目录> --write-manifest`。将两套 .bin、.tar.gz 和 .json 与脚本、publish.py 及生成的 agent.json 经管理连接送到站点私有暂存目录，运行 `python3 deploy/site/stage-agents.py <发行目录>`。将 agent.json 与版本源码一同提交。只有程序摘要、签名和大小等公开元数据进入前端。源码签名密钥、车载安装包和在线升级程序都不进入 Git 仓库。

## 首次接入与密钥轮换

1. 确认站点模板、账号、工作空间、隧道和资源库已经可用。受限服务要求 Linux、Python 3.11+、zstd 1.5+、OpenSSH、systemd 用户服务和站点部署用户的 Docker 权限。发布接收程序中的仓库及工作流编号固定，迁移仓库时需通过管理连接核对更新。勿在公开仓库注册能访问主机的自托管执行器。
2. 在 GitHub 建立 production 环境，部署分支只允许 main，使用单独生成的 Ed25519 密钥。在服务器的受信管理会话中执行 `bash deploy/site/install-delivery.sh <部署公钥路径>`。脚本只更新 ~/services/arena/delivery 和部署用户的专用服务。不要将公钥加入日常 SSH 的 authorized_keys。按 deploy/site/tunnel.yml.in 增加专用路径并验证隧道配置。独立 SSH 只监听 127.0.0.1:17984。接收程序和隧道配置仅由管理员维护，发布包无权改写它们。
3. 通过 GitHub 环境 Secrets 设置 ARENA_SSH_KEY（专用私钥）、ARENA_SSH_USER（站点用户）、ARENA_SSH_HOST_KEY（用已有受信连接取得的 delivery/host_ed25519.pub 前两个字段）。禁用 SSH 转发和密码登录，连接时固定主机公钥。密钥轮换时先暂停发布，更新专用公钥和 GitHub 环境值，再在 main 运行一次。用 `systemctl --user stop arena-site-delivery` 可单独停用发布入口。
4. 更换浏览器仿真构建时，先经管理连接把三份 arena-*.js 和 controllers.json 放入私有暂存目录。用同次构建的 deploy/site/simulation.json 及同目录脚本，在站点执行 `python3 deploy/site/stage-workers.py <暂存目录>`。脚本校验并按摘要安装。Git 仅提交修订信息、字节数和摘要。部署前同步安装新版接收脚本和启动脚本的网关策略。现有版本可复用，无需每次发布重复传输。

## 场景存储升级

场景变换分两次发布。cf112dd 可读写 0009 和 0010，自动升级只到 0009。确认兼容版本部署后备份项目库并核对归档，再启用自动迁移 0010。后续若需回退程序，最低兼容版本为 cf112dd。兼容版本和恢复限制见 doc/frontend/scene-transform.md。CI 的 PostgreSQL 作业使用单独的临时库验证升级及跨连接读写。

## 失败恢复

先查看 Actions 的失败作业。主机在切换失败时恢复原首页和旧程序，再执行本地健康检查。激活前的备份保存在 ~/services/arena/backup/delivery/。如需撤回一个已通过检查的版本，优先在 main 上 revert 对应变更，让新提交完成相同验证。旧提交不可直接覆盖最新 main。网络中断时先确认公网首页的 arena-revision，再在当前 main 重跑工作流。检查 `systemctl --user is-active arena-site-delivery arena-site-accounts arena-site-gateway arena-site-tunnel` 和 `bin/compose ps`。勿删除数据卷。

## 普通应用组件

除 main 和 refactor/effect 的自动检查外，普通分支可通过合并请求或手动运行 Arena CI and delivery 验证。拉取请求仅执行只读检查，不发布产物。

- 前端使用锁定依赖执行 TypeScript、Vite 和 Vitest。
- Rust 执行配置、设备、存储、核心、CLI、应用与机器人运行时单元测试及临时 PostgreSQL 16 设备持久化测试。机器人运行时覆盖 CAN 监视、模拟串口、反馈超时、传感器和碰撞几何，完整私有网格的两项比对单独保留。只使用本次作业创建的服务，不连接现有数据库。
- 资源服务单独构建 React 和 Material UI 网页，执行 Go 格式检查、静态分析、竞态测试和三份 Compose 校验。使用纯程序包内的真实服务在回环地址运行 Playwright、Python 下载器和清单转换测试。测试样例在临时目录生成，CI 不需要真实模型或服务器连接。

全部通过后，main 和 v 开头的版本标签会生成保留 14 天的 arena-linux-x86_64 组件包。在 Actions 对应运行的 Artifacts 中下载，解压外层文件后校验。

```bash
sha256sum -c SHA256SUMS
tar xzf arena-linux-x86_64.tar.gz
```

bin 下有 arena 和 arena-runtime。frontend/dist 包含网页入口和编译后的脚本与样式。deploy/resources 包含客户端和固定版本的下载清单。REVISION 记录源码提交。目标环境为 Ubuntu 24.04 x86_64。此包需配套运行配置、静态资源、数据库、Webots 及原生控制器。CI 不执行 Webots、硬件测试或真机部署。

## 服务器上的独立资源服务

资源任务通过后，main 和 v 开头的版本标签另生成保留 14 天的 `resource-store-linux-amd64`。它使用提交 SHA 作为程序版本，带内置网页、管理命令、systemd 用户服务模板和离线 Compose 构建文件。程序包中数据目录为空，模型和历史清单由资源管理员单独维护。下载并解压 Actions 外层压缩包后执行下列命令。

```bash
sha256sum -c resource-store-linux-amd64.tar.gz.sha256
tar xzf resource-store-linux-amd64.tar.gz
cd resource-store
docker compose up -d --build --wait
```

已有旧数据目录时先配置 `STORE_PATH`。安装和迁移说明见 [Resource Store](../services/resource-store/README.md)。

## 发布版本

维护者在验证过的提交上创建并推送形如 v1.2.3 的标签。工作流重新验证并在 GitHub Releases 分别发布 Arena 组件包、独立资源服务程序包和各自的校验文件。仅发布作业拥有仓库内容写权限。不要把私有部署包、数据库或服务器凭据作为公开产物上传。

资源包同步、设备升级和数据库迁移由管理员另行安排。

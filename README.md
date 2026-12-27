# GKD Arena

[打开 Arena](https://arena.xiayh.com.cn/) · [用户指南](https://github.com/xiayh666/gkd_arena/wiki) · [第一次运行仿真](https://github.com/xiayh666/gkd_arena/wiki/First-simulation) · [故障排查](https://github.com/xiayh666/gkd_arena/wiki/Troubleshooting)

## 在线协作

在已部署的 HTTPS 站点打开 `/register` 创建账号，或从 `/login` 登录。新用户默认等待授权。管理员 `xiayh` 可以在「用户管理」中开通浏览资源、下载资源或使用工作空间的权限，也可以收回权限或停用账号。

「设置 → 资源中心」提供资源库和本机资源。单文件和整包 ZIP 可以保存到下载目录。网页预览模型按账号保存在浏览器中。工作空间权限允许编辑共享项目、机器人和设备。托管与升级见[站点运维](deploy/site/README.md)。

浏览器优先通过局域网直连服务器。即使开启了 Tailscale，同一局域网内也会先尝试物理网卡。无法直连时，网站通过同域 WSS 转发资源和工作空间数据。两条通道都检查账号权限。下载进度旁会显示实际通道，点击左下角插头可重试直连。

站点启动时显示当前步骤和进度，连接停滞时可以重试。设备卡片支持拖动旋转，打开详情时按需下载完整模型。普通局域网无需安装额外工具。跨网也可以使用 Tailscale，部署选项见[站点运维](deploy/site/README.md#多网卡与校园网)。

[![Arena CI and delivery](https://github.com/xiayh666/gkd_arena/actions/workflows/arena.yml/badge.svg)](https://github.com/xiayh666/gkd_arena/actions/workflows/arena.yml)

GKD Arena 是面向机器人仿真与设备调试的工作空间。前端提供场景、机器人和设备编辑器，以及资源中心，Rust 服务负责项目管理、PostgreSQL 持久化、隔离运行及 Webots 接入。

## 在项目中运行和调试

源码分区见 frontend/README.md。新增用例和各作业覆盖范围见 tests/README.md，发布流程见 doc/ci.md。

在「项目」中选择场景，点击「启动仿真」。浏览器用 MuJoCo 计算物理状态，用 WebAssembly 运行电控核心和虚拟设备。用户电脑无需安装 Arena、Webots 或浏览器扩展。首次使用需要工作空间权限，并按提示下载场景和机器人资源。

- 当前站点支持 Heavy 1.0.6、1.0.7 和 Infantry 1.0.3 的指定装配。场景选择直接生效。仿真运行或暂停时，切换页面会询问是否停止仿真。确认后停止并离开，取消则留在当前场景。刷新会结束仿真并释放控制，保留当前标签页的项目与场景选择。
- 「遥控器」和「示教执行」可以从项目顶栏分别打开。「视图」列出可打开的面板，勾选表示已打开。「调试」提供运行诊断、场景检查、电机与 CAN、车载 NUC。只跑网页仿真可跳过 NUC 配置。
- 真车调试需在目标 NUC 上安装 Arena Agent。在「设备 → NUC」登记设备，打开「机器人 → 组件」，在模块树中选「车载 NUC」绑定。SSH 密码按站点和账号明文保存在当前浏览器。仅在可信电脑上使用。

## 源码开发

推荐 Linux x86_64、Rust stable（2024 edition）、Node.js 22、Python 3.12 及 Docker Compose。

```bash
git clone https://github.com/xiayh666/gkd_arena.git
cd gkd_arena
cargo build --locked -p arena-runtime -p arena-cli
cargo run --locked -p arena-cli -- validate --config configs/platform.json
cd frontend
npm ci
npm run build
npm test -- --maxWorkers=2 --testTimeout=60000
```

示例配置可用于离线结构校验。Webots 适配器另需安装 Webots R2025a 并设置 WEBOTS_HOME。请通过 Arena 隔离入口和终端租约操控仿真，禁止挂载宿主机真实 CAN、串口或 Docker 套接字。

## 下载和部署

- [构建产物和版本发布](doc/ci.md) 包含前端应用、Linux 服务、CLI 和资源客户端。
- 车载程序使用服务器私有索引 `programs/index.json`。仅站点管理员可在工作空间读取。公开仓库只提供空样例，签发与预置见 doc/ci.md。
- [资源中心](deploy/resources/README.md#网页资源中心) 可在工作台统一管理本机资源，也可从场景、机器人、设备等预览中按需打开。浏览器校验文件后跨项目复用。仿真主机安装器单独支持依赖补齐和断点续传。
- [独立资源服务](services/resource-store/README.md) 可以独立部署和升级。内置 Material 资源中心、按部件和型号检索、三维预览、批量下载、版本记录与 OpenAPI 调试。默认端口 8090。
- [完整仿真部署](deploy/portable/README.md) 适用于已经准备好的私有部署包。公开仓库不包含原生电控、Webots 运行库、业务数据和模型文件，直接克隆后无法仅用 Compose 启动完整仿真。

## 目录

| 目录 | 用途 |
| --- | --- |
| frontend | React、TypeScript、Three.js 编辑器，测试按层放在 frontend/tests |
| tests | 测试地图、Python 套件和专用环境检查 |
| crates | Rust 运行服务、CLI、设备、存储和仿真适配 |
| configs、assets | 运行配置、模型定义和测试夹具 |
| deploy | 容器、资源分发与部署工具 |
| services/resource-store | 可独立构建的 Go 资源服务、网页和发布工具 |
| tools | 模型导入、配置生成及验证工具 |

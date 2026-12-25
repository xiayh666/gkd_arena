# GKD Arena

[![Arena CI and delivery](https://github.com/xiayh666/gkd_arena/actions/workflows/arena.yml/badge.svg)](https://github.com/xiayh666/gkd_arena/actions/workflows/arena.yml)

GKD Arena 是面向机器人仿真的工作空间。前端提供场景、机器人、设备编辑和资源包下载中心，Rust 服务负责项目管理、PostgreSQL 持久化、隔离运行及 Webots 接入。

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
- [资源包下载中心](deploy/resources/README.md) 支持依赖补齐、SHA-256 校验和断点续传。清单随源码发布，大模型由独立资源服务提供。
- [完整仿真部署](deploy/portable/README.md) 适用于已经准备好的私有部署包。公开仓库不包含原生电控、Webots 运行库、业务数据和模型文件，直接克隆后无法仅用 Compose 启动完整仿真。

## 目录

| 目录 | 用途 |
| --- | --- |
| frontend | React、TypeScript、Three.js 编辑器 |
| crates | Rust 运行服务、CLI、设备、存储和仿真适配 |
| configs、assets | 运行配置、模型定义和测试夹具 |
| deploy | 容器、资源分发与部署工具 |
| tools | 模型导入、配置生成及验证工具 |

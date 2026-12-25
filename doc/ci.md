# Arena 构建与交付

向 main 提交、提交以 main 为目标的合并请求，或在 Actions 中手动运行 Arena CI and delivery 会触发检查。普通分支通过合并请求验证。拉取请求仅执行只读检查，不发布产物。

- 前端使用锁定依赖执行 TypeScript、Vite 和 Vitest。
- Rust 执行配置、设备、存储、核心、CLI、运行服务单元测试及临时 PostgreSQL 16 设备持久化测试。只使用本次作业创建的服务，不连接现有数据库。
- 资源服务执行下载器单元测试、Python 编译和两份 Compose 静态校验。

全部通过后，main 和手动运行会生成保留 14 天的 arena-linux-x86_64 组件包。在 Actions 对应运行的 Artifacts 中下载，解压外层文件后校验。

```bash
sha256sum -c SHA256SUMS
tar xzf arena-linux-x86_64.tar.gz
```

bin 下有 arena 和 arena-runtime。frontend/dist 包含网页入口和编译后的脚本与样式。deploy/resources 包含客户端和固定版本的下载清单。REVISION 记录源码提交。目标环境为 Ubuntu 24.04 x86_64。此包需配套运行配置、静态资源、数据库、Webots 及原生控制器。CI 不执行 Webots、硬件测试或真机部署。

## 发布版本

维护者在验证过的提交上创建并推送形如 v1.2.3 的标签。工作流重新验证并在 GitHub Releases 发布该标签对应的组件包和校验文件。仅发布作业拥有仓库内容写权限。不要把私有部署包、数据库或一体机凭据作为公开产物上传。

一体机的资源同步和自动部署尚未启用。

# Arena 资源中心

## 网页资源中心

从「设置 → 资源中心」进入。旧的 `/resources` 及带参数的地址仍可打开。

托管站点在 `/register` 注册，管理员在 `/users` 授权。选择「浏览资源」后可以搜索资源包、查看缩略图和包内文件信息。选择「下载资源」还可以下载单个文件和 ZIP，并使用「本机资源」缓存模型。「使用工作空间」还包括共享项目和仿真操作。具体说明见 [站点运维](../site/README.md)。

托管站点的「资源库」优先通过 WebRTC 直连一体机获取目录、原文件和 ZIP。无法直连时可自动改用同域 WSS。下载时可查看进度和速度，支持取消、重试和完整性校验。保存到下载目录的文件与 IndexedDB 预览缓存分别管理。内网独立 Resource Store 与本地 Compose 保留原有入口。

设备卡片使用单独的三维首帧和轻量模型。工作空间加载可见卡片时，浏览器经授权的数据通道读取清单中相应模型的 `preview`，校验大小和 SHA-256，按账号和内容摘要缓存。卡片预览不会将完整模型标成已下载，也不会加入用户的下载队列。重新发布设备模型时按[站点构建步骤](../site/README.md#构建站点)更新预览。生成的 GLB 只部署到一体机的私有预览目录。

进入「设置 → 资源中心 → 本机资源」或访问 `/settings/resources?tab=local`，可按型号、名称、分类或版本查询，在资源包右侧点下载，或展开包后只下载一项。已下载、待下载、任务三种筛选用于查找本机状态。没有选择资源时不会预取大型模型。目录只加载缩略图和业务数据。

在场景、机器人详情与装配、设备、「示教执行」或避障实验中使用缺失的已发布资源时，界面会显示下载入口。列表中打开项目、机器人和设备时，所需资源直接列在「资源中心」对话框里。已有文件按内容去重，按钮显示本次缺失的大小。确认下载后可以等待自动继续，或转到后台，在当前标签页切换工作区。选「暂不下载」不会启动任务。移除本机副本前会再次确认。

浏览器将校验后的二进制文件按 SHA-256 保存到 IndexedDB。同一站点、浏览器和用户配置中的所有项目可复用，刷新或重启浏览器后仍可读取。建议使用稳定的 HTTPS 域名。换浏览器、换域名或端口、使用隐私窗口，或清除站点数据后都可能需要重新下载。可通过「设置 → 浏览器存储 → 申请持久存储」减少浏览器自行回收的机会，最终取决于浏览器授权。空间不足时释放资源后重试。浏览器关闭会中断未完成的传输，重试时已校验的文件会跳过，未完成的文件从头下载。

运行 Webots 的电脑需要本机磁盘上的碰撞网格、原生程序和数据库，详见[本机服务](../../doc/vehicle-debug/README.md)。下载网页资源只影响当前浏览器。管理机器从回环地址访问 `/settings/resources?target=server` 可使用原有仿真服务安装器。该安装器在主机文件系统中工作，独立维护依赖、备份和断点续传。

### 在新界面调用资源中心

1. 将网页用到的 GLB、STL 或 BIN 通过资源发布流程纳入 `deploy/resources/catalog.json`。本地构建由 Vite 提取 `frontend/dist/` 下的条目。托管站点在一体机上读取清单，浏览器经授权的数据通道获取网页子集。发布清单或封面更新后要重启站点账号服务。
2. 在需要预览的位置使用 `frontend/src/downloads/DownloadGate.tsx`。传入当前操作需要的文件 URL。列表开启前在隐藏区域准备视图时，提供 `onDefer` 回调关闭准备状态。普通视图直接显示下载入口，无需跳转路由。
3. 在子组件中用 `loadGLB(url)` 解析本机模型，其他二进制格式用 `loadBinary`。已登记的文件只从本机读取，下载按钮统一使用 `downloads.enqueue`，业务页面不要在挂载时调用它。可参考 `SceneViewport.tsx`、`scene-view.ts` 和 `DeviceModelViewport.tsx`。
4. 新的二进制资源、上传与运行时输出使用 `downloads/resources.ts` 的 `resourceResponse`。工作空间请求使用 `downloads/workspace.ts` 的 `workspaceResponse`。在 `services/arena-accounts` 中按需登记允许的路径与权限。托管站点不支持直接用 `fetch`、静态图片 URL 或下载链接读取资源。

```tsx
<DownloadGate subject="场景预览" urls={[world.mesh_url, robot.visual?.url]}>
  <Preview world={world} robot={robot} />
</DownloadGate>
```

### 网站部署

请按[站点运维](../site/README.md)构建独立站点。资源清单、封面、文件、模型与工作空间数据优先使用 WebRTC 直连。无法直连时，支持备用通道的站点通过同域 WSS 传输，文件仍受账号权限保护。可从左下角的插头图标重试直连。后续章节中的内网 HTTP 地址用于管理资源服务和安装主机资源，不应发布到公网。

## 一体机

已使用 systemd 的 Linux 主机可按[用户服务部署指南](../../services/resource-store/systemd/README.md)运行单文件程序。服务可在 SSH 退出后保持在线。管理操作在服务根目录执行，将下文的 `docker compose run --rm admin` 改为 `./current/resource-store`，将 `/inbox/release` 改为 `inbox/release`。以下启动命令适用于 Compose。

[Resource Store](../../services/resource-store/README.md) 是单独运行的资源服务。使用带资源的首装包时，先在安装目录校验并解压。以下命令以 Linux x86_64 的 0.2.0 首装包为例。

```bash
sha256sum -c arena-resource-store-0.2.0-linux-amd64-initial.tar.gz.sha256
tar xzf arena-resource-store-0.2.0-linux-amd64-initial.tar.gz
cd resource-store
docker compose up -d --build --wait
curl -f http://127.0.0.1:8090/readyz
```

浏览器打开 `http://一体机地址:8090/`，按资源包或文件查找模型，使用格式、标签和自定义筛选，点击文件可预览 GLB、OBJ 和 STL。批量下载可自动合并依赖。网页 ZIP 供查看、分享和独立使用。安装到仿真主机时使用下方的「一键补齐」，它会按软件固定的清单恢复目录结构。

### 接入其他程序

打开 `/#api` 选择接口并发送请求，可复制示例或导入 `/api/v1/openapi.json`。以下命令在一体机本地执行，若绑定了指定网卡请调整地址。

```bash
base=http://127.0.0.1:8090
curl -fsSG "$base/api/v1/files" --data-urlencode "q=左臂肩部" -d format=OBJ
curl -fsS "$base/api/v1/files?q=4310"
curl -fL "$base/api/v1/resources/world/files/field.stl" -o field.stl
curl -fL "$base/api/v1/download?resource=heavy&resource=world&deps=1" -o selection.zip
```

返回的 `download_url` 从服务根地址解析，已经固定清单版本。其他浏览器前端需要在服务的 `STORE_ALLOWED_ORIGINS` 中逐一填写开发服务器的来源。Arena 的内置安装器由本地服务代为下载，不需要跨域权限。

默认仅供可信局域网使用，无需登录即可读取所有当前和历史资源。请限制访问范围，勿直接暴露到公网。

旧版 `arena-store/store/` 目录可直接复用。先在旧服务目录运行 `docker compose down` 释放端口，在新服务的 `.env` 中设置 `STORE_PATH=/旧目录的绝对路径/arena-store/store`，再启动新服务。已有数据无需再次拷贝。纯程序包不携带模型，空目录首次启动时会等待发布。升级服务时保留数据目录。

## 仿真主机安装

在解压后的 `gkd-arena` 目录创建 `.env`，把 `ARENA_RESOURCE_URL` 设为一体机的**根地址**，例如 `ARENA_RESOURCE_URL=http://192.168.1.20:8090`。另一台机器上的服务必须使用实际可达的地址。如果使用了网络代理，请为一体机 IP 设置 `NO_PROXY` 或 `no_proxy`，保证下载进程直连。

执行 `docker compose up -d`，打开 `http://127.0.0.1:17900/settings/resources?target=server`，点击「一键补齐」。启动所需的普通场地、机器人和设备依赖会按顺序下载。完成后 Arena 自动启动，其他主机资源可在仿真服务页单独安装。下载器需要对本地资源目录有写权限，默认 UID/GID 1000，可用 `ARENA_RESOURCE_UID`、`ARENA_RESOURCE_GID` 调整。

先停止使用待更新资源的场景。客户端只信任随软件交付的清单。已下载的资源按原路径共享，可离线使用。每个文件校验 SHA-256 后才替换目标，已有的不同版本保留为 `.arena-backup-摘要`。断点写入 `.arena-part`，失败或重启后再次点击下载即可续传。

## 发布资源

在具备完整资源、私有部署文件和前端构建产物的工作树内生成。公开源码本身不含模型。以下命令在 Arena 根目录执行，使用专用暂存目录，防止直接改写线上清单。

```bash
(cd frontend && npm run build)
python3 tools/resource_store.py .resource-store
cp .resource-store/arena-install.json deploy/resources/catalog.json
python3 tools/package_compose.py --software-only /tmp/arena-software.tar.gz
```

[library.json](library.json) 管理名称、图标、分类、标签、版本系列、依赖和匹配规则。发布脚本按定义顺序匹配，新增模型没有匹配时会报错。重装部件从 PROTO 和装配定义识别，电机名取自设备资料库。分类、标签和文案的更新无需重编译服务或修改网页。

同次发布生成两份清单。只把 `catalog.json` 和 `objects/` 随资源服务交付。服务端清单以 `filename`、`label` 和 `group` 描述文件，场地模型相同的预览副本合并，步兵网格归入 Infantry。含安装路径的 `arena-install.json` 仅随软件交付，复制到软件端的 `deploy/resources/catalog.json`。生成时检查两份清单覆盖的摘要和大小完全一致。不要把服务端清单复制到软件端。

已有 0.1.0 数据时，可用下列命令从固定的安装清单重新生成服务端元数据。升级一体机程序后，将生成的 `catalog.json` 放入一体机空的 `inbox/release/`，再执行下方发布命令。相同摘要的数据只校验和复用，缺少对象时发布会停止。

```bash
python3 tools/resource_library.py deploy/resources/catalog.json .resource-store/metadata
```

发布工具按白名单分离 GLB、OBJ、STL 和 BIN，保留 PROTO、世界文件、索引和贴图。分发前检查导入模型与装配方案的授权。首次部署可打包当前资源，输出文件名按实际版本和架构调整。

```bash
python3 services/resource-store/package.py /tmp/arena-resource-store-0.2.0-linux-amd64-initial.tar.gz \
  --data .resource-store --version 0.2.0 --arch amd64
```

日常更新将 `.resource-store/` 内的 `catalog.json` 和 `objects/` 传到一体机的 `resource-store/inbox/release/`，不要覆盖在线的 `store/`。在一体机服务目录执行下列命令。

```bash
docker compose run --rm admin publish -from /inbox/release -dry-run
docker compose run --rm admin publish -from /inbox/release
docker compose run --rm admin verify -all
```

服务会复用相同对象，保留历史版本。更新清单或新增资源包时还要同步交付 Arena 客户端清单及相应模型定义。单独安装模型文件不会更新数据库、注册新机器人或改变现有项目配置。通用目录导入功能供其他客户端使用，Arena 的资源包由 `tools/resource_store.py` 生成。

## 本地开发

从仓库根目录运行 `docker compose -f deploy/resources/compose.yaml up -d --build` 可以只读托管已有的 `.resource-store/`。另开终端执行 `ARENA_RESOURCE_DEV=1 ARENA_RESOURCE_URL=http://127.0.0.1:8090 python3 deploy/resources/client.py`。Vite 代理本地 17901，预览文件写入 `frontend/public`。开发环境仍需原来的 Arena 服务。

```bash
(cd services/resource-store/web && npm ci --no-audit --no-fund && npm run build)
(cd services/resource-store && go test -race ./... && go build -o /tmp/resource-store .)
RESOURCE_STORE_BIN=/tmp/resource-store python3 -B tests/python/run.py resources
```

集成测试仅使用临时目录与回环地址，核对两份清单的文件覆盖、分类、模型名称和断点续传。独立前端的 Playwright 用法见 [Resource Store](../../services/resource-store/README.md)。

# Resource Store

一台 Linux 主机就能提供资源包浏览、版本记录、文件下载和磁盘状态页面。服务端只依赖本地文件系统，网页内置在单个 Go 程序中。发布工具和下载服务共用同一份数据格式，可以独立于任何客户端部署。

已经使用 systemd 的 Linux 主机可以按[用户服务部署指南](systemd/README.md)直接托管单文件程序。以下 Compose 步骤供容器部署使用。同一台主机只需启动一份服务。

## 找到并下载资源

网页默认按资源包浏览，同名系列通过版本按钮切换。点击卡片名称展开文件列表，也可以切到「文件」跨包查找。支持名称、型号、文件名、部件或至少 8 位 SHA-256 前缀。用空格组合关键词。多个文件格式匹配任意一个，多个标签需要同时满足。分类和标签来自发布数据。

- 点击文件名查看详情。GLB、OBJ 和 STL 使用内置 WebGL 2 预览，超过 12 MiB 时点击按钮才加载。拖动旋转，滚轮缩放，右键平移。外部纹理和独立材质引用不会自动联网加载。
- 卡片的「下载」只下载选中的版本。详情页可选择包含依赖。「批量下载」使用当前筛选结果和已选版本，每次最多选 100 个包，共用依赖只打包一次。显示的大小是文件总量，ZIP 头部会增加少量字节。
- 星标和「保存当前筛选」保存在本机浏览器，切换浏览器或清除站点数据会失去这些设置。历史发布从「版本记录」进入，查看清单无需切换服务器当前版本。
- 「API 接入」支持在线调试、复制 curl、Python、JavaScript 示例和下载 OpenAPI。网页、预览器和接口定义全部内嵌，无需 CDN。

## 网页应用层

网页由 web/src/application/store.ts 创建独立的 Effect 运行时。web/src/browser.ts 提供只读传输、页面可见性、偏好存储和剪贴板。网页可以脱离 Arena 工作空间、账号服务和构建目录运行。

web/src/application/catalog.ts 组织目录、版本、分页、手动请求和预览。完整清单固定第一批结果的版本，逐页校验偏移与总数。刷新失败时仍保留完整快照，直到下一次成功后恢复在线。application/query.ts 让同一选择只保留一项在途读取。切换选择时释放旧查询和预览，解析较慢的模型即使迟到也会释放。收藏和筛选由 application/preferences.ts 管理，浏览器不允许存储时提示只在本次访问中保留。

web/tests/unit 按目录、查询、预览、偏好和宿主关闭组织用例。web/tests/library.spec.ts 通过回环服务检查实际网页。GitHub Actions 的 resources 作业执行这两组检查。

## 首次启动

在可信局域网的 Linux 主机上准备 Docker 和 Compose v2。确认安装包架构与 `uname -m` 一致，x86_64 选 amd64，aarch64 选 arm64。把包和同名的 `.sha256` 文件放在一起，校验并解压到**新目录**。把下方文件名换成收到的包名。

```bash
sha256sum -c resource-store-linux-amd64.tar.gz.sha256
tar xzf resource-store-linux-amd64.tar.gz
cd resource-store
docker compose up -d --build --wait
```

浏览器打开 `http://一体机地址:8090/`。首装包带有资源，纯程序包首次打开显示「等待发布」。两个包都可以离线建镜像，启动无需 Go、Node、数据库或外部镜像。内置的 `./resource-store` 也能直接运行，默认只监听本机。

```bash
./resource-store serve -data ./store -listen 127.0.0.1:8090
```

Compose 默认绑定所有 IPv4 地址。服务允许访问者读取当前和历史资源、清单与容量信息。只让可信设备接入。跨网访问前请在网关配置认证和 HTTPS。需要限制到指定网卡时，在启动前把 `STORE_BIND=局域网网卡的IP` 写入 `.env`。

## 指定数据盘

`store/` 存放数据，`inbox/` 暂存待发布文件。已解压的旧版资源目录只要包含 `catalog.json` 和 `objects/` 即可复用。可以直接把安装包解压到数据盘，也可以在 Compose 同目录创建 `.env` 调整以下选项。

```dotenv
STORE_PATH=/mnt/resources/store
STORE_INBOX=/mnt/resources/inbox
STORE_PORT=8090
STORE_RESERVE_MIB=1024
STORE_LIMIT=12
STORE_ALLOWED_ORIGINS=
STORE_UID=1000
STORE_GID=1000
```

先确认数据盘已经挂载，把首装包内的整个 `store/` 移到指定位置，或准备一个空目录。使用 `id -u` 和 `id -g` 确认管理用户。它需要有权写入数据目录、读取导入目录。下载容器使用只读挂载。更改配置后再次执行启动命令。

## 发布和回滚

仅在主机本地执行管理命令。默认路径可直接用 `./resource-store`。设置过 Compose 的 `.env` 时，推荐用下方的 `docker compose run`，它会采用相同的目录和预留空间。临时管理容器禁用联网。若从源码运行，先执行 `mkdir -p store inbox`，再执行启动命令。

### 普通目录

将允许分发的文件单独放入 `inbox/demo/`，支持子目录。以下示例创建一个包。更新时用相同 ID 和新版本号。需要依赖时可追加 `-requires base,materials`。可用 `-category`、`-tags` 和 `-description` 设置分组、标签和简介。

```bash
docker compose run --rm admin add -from /inbox/demo -id demo -name 示例 -version 1 -category 工装 -tags 装配,夹具 -dry-run
docker compose run --rm admin add -from /inbox/demo -id demo -name 示例 -version 1 -category 工装 -tags 装配,夹具
```

通用目录导入会保留相对目录供旧客户端使用。网页和 v1 下载只展示文件名，同包同名文件自动加上数字后缀。需要可读的文件标签或完全隔离发布目录时，使用下方的完整清单。会跳过隐藏项，拒绝符号链接和部分私有文件后缀。发布前请人工确认目录内容和分发权限，避免直接导入项目根目录或个人目录。`add` 保留其他包。

### 完整清单

将新清单和对象放到 `inbox/release/catalog.json` 与 `inbox/release/objects/`。`publish` 整体切换当前清单。相同摘要的内容只存一次，已验证的旧对象可以从导入目录省略。旧清单会自动存入 `revisions/`，旧客户端下载原摘要仍然有效。

```bash
docker compose run --rm admin publish -from /inbox/release -dry-run
docker compose run --rm admin publish -from /inbox/release
docker compose run --rm admin list
docker compose run --rm admin verify -all
```

`-dry-run` 只核对内容和空间。实际发布前检查依赖、尺寸、摘要和预留空间，最后原子切换清单。服务通常在 2 秒内发现更新，网页每 10 秒刷新一次。带星号的清单是当前版本。用版本记录页「复制版本号」，或用 `list` 取出 64 位清单 SHA-256，替换下方占位符。

```bash
docker compose run --rm admin rollback -revision FULL_CATALOG_SHA256
```

回滚前会重新校验目标版本。旧对象仍可下载，回滚不能撤回已经公开的文件。服务不会自动清理历史。请根据容量规划备份和保留周期。中断发布后可重新执行，已完整写入的内容会复用。

## 诊断与升级

- `docker compose ps` 和 `docker compose logs --tail 80 store` 可查看运行状态。`/healthz` 表示进程存活，`/readyz` 返回 200 才表示当前清单就绪。空库或已知异常返回 503。
- 发现清单更新错误时保留上一次有效版本。启动和切换时检查当前对象是否存在且长度正确，读取时校验内容。发现损坏后从可信备份恢复或重新发布完整源，执行 `verify -all` 核验所有版本。大库全量校验需要读取整个卷中被清单引用的文件。
- 运行状态中的传输计数随服务重启清零。磁盘可用量来自挂载卷，已发布大小只统计清单引用的去重内容。预留值限制新发布，下载不受影响。
- 备份时暂停发布，保留完整 `store/` 和单独的本地配置。升级时先备份，再将纯程序包解压到新目录，把 `STORE_PATH` 指向原数据目录。停止旧实例后用新目录启动并验证 `/readyz`。不要用首装包覆盖旧库。
- 原生 CLI 不自动读取 Compose 的 `.env`。可显式传 `-data /mnt/resources/store` 和 `-reserve-mib 1024`，或导出对应环境变量。离线包的 `image/` 目录含指向同一可执行文件的硬链接，下载与管理容器共用以程序摘要命名的本地镜像。升级时请完整解压。源码版更新后执行 `docker compose --profile tools build admin` 更新管理镜像。

## 只读 HTTP 接口

在服务根地址添加 `/#api` 打开调试页。可将 `/api/v1/openapi.json` 导入支持 OpenAPI 3 的工具。如果从本地文件导入，设置服务根地址作为服务器。以下以本机 8090 为例。

```bash
base=http://127.0.0.1:8090
curl -fsS "$base/api/v1/resources"
curl -fsSG "$base/api/v1/files" --data-urlencode "q=夹具" -d format=STL -d limit=10
curl -fL "$base/api/v1/resources/demo/download?deps=1" -o demo.zip
```

| 请求 | 用途 |
| --- | --- |
| `GET /api/v1/resources` | 检索资源包，返回可用分类、标签、格式及统计 |
| `GET /api/v1/files` | 跨资源搜索文件，可用 `resource` 限定包 ID |
| `GET /api/v1/resources/{id}` | 查询单包元数据 |
| `GET /api/v1/resources/{id}/files` | 包内搜索与分组 |
| `GET /api/v1/resources/{id}/files/{filename}` | 下载单个文件，支持 Range、ETag、HEAD |
| `GET /api/v1/resources/{id}/download` | 流式 ZIP，可加 `deps=1` |
| `GET /api/v1/download?resource=one&resource=two&deps=1` | 批量下载，使用重复的 resource 参数 |
| `GET /api/v1/index.json` | 导出完整的资源和文件索引 |
| `GET /api/v1/status` | 当前及历史清单、已知异常、容量、并发与传输量 |
| `GET /healthz` 和 `GET /readyz` | 进程存活及资源就绪 |

查询支持 `q`、`category`、`tag`、`format`、`group`、`sort`、`limit`、`offset`。分类、分组、格式可重复取并集，标签可重复取交集。排序支持 `name`、`size`、`-size`。每页默认 50 条，最多 200 条。响应的 `items` 为当前页，`total` 为匹配总数。后续分页传回首个响应的 `revision`，可避免跨发布拼页。文件大小按字节计。下载链接使用服务根相对地址，已固定对应版本。

```js
const base = "http://127.0.0.1:8090";
const response = await fetch(new URL("/api/v1/files?format=GLB&limit=1", base));
if (!response.ok) throw new Error(response.statusText);
const { items } = await response.json();
if (items.length) console.log(new URL(items[0].download_url, base).href);
```

网页同源访问无需设置。其他前端跨域读取 v1 时，使用 `STORE_ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173` 列出准确的协议、主机和端口，生效需重启。默认不允许跨域读取，不支持通配符。此选项只控制浏览器跨域访问，服务没有登录和写入接口。发布、修改和回滚在主机执行。

查询错误返回 400 或 404，JSON 错误详情见 `error.message`。并发传输已满时返回 503 和 `Retry-After`。ZIP 不在磁盘上生成临时文件，需要续传时下载单文件。旧版客户端仍可使用 `/objects/{sha256}`、`/catalog.json`、`/catalogs/{revision}.json` 和 `/packages/{id}.zip`。旧清单原文和旧版 ZIP 可能包含发布者提供的相对路径。新集成直接使用 v1。

### 发布清单

`schema` 为 1。包 ID 可用字母、数字、点、下划线和短横线，首字符需是字母或数字。依赖通过 ID 引用。包的 `series` 相同时，页面将其合并为一行，默认选用清单中首个版本。分类和标签可自由命名。可选的 `icon` 支持 map、bot、cpu、boxes、flask，其他资源使用通用图标。

每个文件用 `filename` 提供独立文件名、`label` 提供显示名称、`group` 提供分组。文件内容以 SHA-256 对应到对象库。旧格式的 `path` 与 `filename` 互斥。下面示例使用零字节文件，仍需将同名摘要的空文件放在 `objects/` 中。

```json
{
  "schema": 1,
  "packages": [{
    "id": "demo", "name": "示例", "category": "工装", "version": "1", "requires": [],
    "series": "demo", "description": "安装说明与示例文件", "tags": ["装配", "夹具"],
    "files": [{
      "filename": "notes.txt", "label": "安装说明", "group": "文档", "size": 0,
      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    }]
  }]
}
```

## 从源码独立构建

整个目录可单独维护。Linux 源码构建使用 Go 1.25 或以上、Node.js 22 和 npm。打包使用 Python 3.11 或以上。先构建网页，再执行 Go 命令。源码版 Dockerfile 自动执行这两步。离线包已包含编译结果。

```bash
(cd web && npm ci --no-audit --no-fund && npm run build)
go test -race ./...
go vet ./...
CGO_ENABLED=0 go build -trimpath -o resource-store .
python3 package.py dist/resource-store-linux-amd64.tar.gz --arch amd64
python3 package.py dist/resource-store-linux-arm64.tar.gz --arch arm64
python3 package.py dist/resource-store-initial.tar.gz --data ./store
```

浏览器测试使用独立的临时资源库。执行 `(cd web && npx playwright install chromium --only-shell && npm test)`。本地联调时启动 8090 的服务，再在 web 目录执行 `npm run dev`。

打包脚本自动重建前端。默认包只有程序、离线构建文件、说明和空目录。`--data` 只加入当前清单及其引用的对象，适合首次分发，无法代替完整备份。打包器拒绝覆盖已有包，生成同名 `.sha256` 文件。带资源的包应在获准范围内单独分发。

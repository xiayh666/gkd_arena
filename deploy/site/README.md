# Arena 站点运维

## 注册与授权

1. 打开站点的 `/register`，填写用户名和两次密码。用户名支持汉字、英文字母、数字、点、下划线和短横线，长度为 2 至 32 个字符，首字符为汉字、字母或数字。英文字母按小写保存。注册和修改密码需 8 至 128 个字符，至少有一个英文字母和一个数字，不允许空格或其他空白字符。可同时使用符号，无大小写组合要求。原密码仍可用于登录。
2. 注册成功后自动登录，显示「等待管理员授权」。把注册的用户名告知管理员。首次授权后页面自动更新，用户也可点击「检查权限」。
3. `xiayh` 在 `/login` 登录，在左侧「用户管理」或 `/users` 中查看待授权人数、搜索用户名。核对申请人后点击「授权」，选择范围，点击「保存权限」。已开通的账号使用「管理」修改。只有 `xiayh` 可以管理其他用户，不能停用或降级自己。
4. 登录用户可以在左下角账号菜单里修改密码或退出登录。等待授权页也有这两个操作。修改密码会退出其他设备。会话有效期为 7 天。

| 授权范围 | 用户可以做什么 |
| --- | --- |
| 待授权 | 登录、改密、退出、检查授权。新用户默认使用此项 |
| 浏览资源 | 查看资源包、缩略图、分组和文件信息 |
| 下载资源 | 包含浏览权限，可下载原文件、整包 ZIP，按需保存网页模型并预览支持的模型 |
| 使用工作空间 | 包含下载权限，可编辑共享项目、机器人和设备，在本机运行仿真及使用调试工具 |

只需要模型时选择「下载资源」。用户共用项目文档和机器人定义。每个浏览器标签页单独运行 MuJoCo，用户在项目中切换场景不会改变服务器加载的项目。

「管理」中选择「待授权」会收回访问权限。开启「停用账号」并确认会注销所有设备并禁止登录，恢复后需重新登录。「变更记录」显示最近 20 次授权与停用操作。网关按每次请求检查当前权限，浏览器会定期同步。已经下载到设备的副本和已经发送的内容无法远程收回。

## 获取资源

- 「设置 → 资源中心」中的「资源库」可按名称、标签、类别搜索，点击资源包后按文件名称或分组查找。单文件和 ZIP 由浏览器保存到下载目录。直接访问 `/settings/resources?tab=library` 可打开此页。
- 「本机资源」在浏览器中校验并保存网页预览模型。相同站点、账号和浏览器中的不同项目可复用。更换浏览器、域名、用户或清理站点数据后可能需要再次下载。仿真模块仅向工作空间用户提供。
- 三维预览需要把模型传到浏览器，因此受下载权限保护。只浏览目录时不会预取大模型。文件夹中的 ZIP 与浏览器内的预览缓存分别管理。
- 本文的权限适用于托管站点。内网独立 Resource Store 仍为可信网络的只读服务，无站点登录。部署时应限制其访问范围，只向公网发布 Arena 的 HTTPS 入口。主机安装器与真车示教入口保留在本地。

## 正式站自动部署

推送 main 会执行 GitHub Actions。流程、安装与故障恢复见 doc/ci.md。网页入口、脚本和样式、账号网关、Rust 工作空间随验证过的提交发布。账号、资源库、项目、模型、站点配置、发布通道与仿真程序独立保存。后面的手工部署章节用于首次建站和故障维护。

站点按权限读取项目文档。MuJoCo 和电控 Worker 在每个浏览器标签页独立运行。刷新释放本次运行，前进、后退和站内切页需要先停止仿真。NUC 调试经浏览器直连目标设备的 WSS。工作空间接口不向内网服务转发加载项目、仿真启停、操控、CAN 或导航指令。

仿真程序与模型共用 arena-file 资源通道。访问 /engines/arena-<名称>-<摘要>.js 需要工作空间权限，网关只从 site/web/engines/ 读取三种指定程序，HTTP 无法下载正文。/site-app/arena-init- 开头的地址只返回不缓存的固定启动脚本，每次检查工作空间权限。页面保留原安全策略，启动脚本按 SHA-256 校验收到的程序，再在独立 Worker 中执行。授权浏览器可以取得运行代码，请勿在模块中嵌入口令或密钥。

打开项目即准备物理引擎和当前文档的静态模型，含导航程序的场景才提前准备定位与规划模块。仿真时钟、控制器和虚拟设备在用户点击启动后才创建。程序按账号缓存在浏览器 IndexedDB，重开时校验大小与摘要，版本变化或数据损坏时自动重取，存储不可用时仅在当前项目内复用。

工作空间用户从「设备 → NUC」下载车载 Agent 安装包，从「机器人 → 组件 → 车载 NUC」检查和安装更新。安装包和签名程序单独存放在 site/web/agents/，经 arena-file 按架构和 SHA-256 提供，禁止 HTTP 直取。签发和预置步骤见 doc/ci.md。应用部署只分发网页中的发行清单，车辆需单独确认安装。

车载程序另存在 site/web/programs/。账号服务仅允许有工作空间权限的站点管理员经 arena-file 读取索引和索引内的包，禁止 HTTP 直取。程序索引在每次请求时读取，预置或撤下版本无需重新发布网页或重启服务。车端 Agent 安装前独立验签。

## 浏览器如何连接服务器

登录后，浏览器通过同域 `POST /api/account/peer` 协商 WebRTC。站点声明 `hostFirst: v1` 时，浏览器先尝试从服务器的物理网卡建立直连。首轮不访问 STUN，也不提交浏览器的候选地址。HTTPS 协商最多等待 4 秒，拿到答复后另留 1.3 秒建立数据通道。若局域网不可达，再用完整候选尝试 WebRTC，可选的 Tailscale 网卡在这一轮参与。

站点提供 `fallback: wss` 时，完整协商在 8.5 秒内无法连接便尝试同域 `/api/account/channel/{kind}` 加密 WebSocket。只提供单轮协商的旧站仍沿用 4.5 秒预算。代理和隧道需要支持 WebSocket 升级。两条路径均检查登录和授权，不公开文件目录。权限、限流或协议错误不会触发换路。网站转发会占用站点带宽。

- 左下角的插头和下载框显示数据实际经过的通道。只有服务器选中了物理网卡，且对端在同一有效子网，才显示「局域网直连」。选中 Tailscale 网卡显示「Tailscale 直连」。无法确认网络或候选对改变时，显示「WebRTC 直连」。通过同域 WSS 时显示「网站转发」，点击插头可重试直连。
- 空闲约 3 分钟后，服务器会释放 WebRTC 连接。下次请求时浏览器重新协商，空闲期间不轮询。没有活动套接字或任务的旧转发连接也可在下次使用时重新选路。下载或写入中途不会主动换路。只有能从头重读的文件和 GET 请求可在中断后重试，写入不会自动重放。
- 授权后，浏览器按版本读取小尺寸封面和网页清单。封面一起解码后再显示，可见的设备卡片再加载轻量三维预览。完整模型在确认下载后才传输。封面和清单按账号缓存在本机。模型按内容摘要校验后进入 IndexedDB。原文件和 ZIP 在校验完成后交给浏览器保存，较大的包需要足够的浏览器内存。
- 支持流式解压的浏览器可接收压缩后的模型和整包，校验使用解压后的数据。下载框显示还原的文件大小和进度，可以取消或重试。
- 两端能直接通信时优先使用 WebRTC。模板用 `ARENA_PEER_STUN=stun:stun.cloudflare.com:3478` 发现网络地址，STUN 服务会看到连接端的网络地址，不承载资源。只在局域网使用时可将值置空。备用 WSS 使用现有 HTTPS 入口，无需配置 TURN。
- 多网卡主机可用 `ARENA_PEER_INTERFACE` 指定服务器的物理网卡名。可选的 `ARENA_PEER_TCP` 接受服务器的局域网 IPv4 和空闲端口，例如 `192.168.1.20:17984`，为兼容浏览器提供额外的直连候选。这个地址仅用于 ICE 协商后的直连，不提供网页或文件接口。渲染时可用 `--peer-interface` 和 `--peer-tcp` 指定这两项。
- 直连失败时检查网卡、VPN 路由、WebRTC 策略和 UDP 通信。若网站通道也失败，请检查登录权限、网关版本和 WebSocket 升级。保持内网资源服务和运行端口私有。

### 多网卡与校园网

局域网直连默认可用。客户端和服务器也可以加入获准互访的 VPN，然后照常打开 HTTPS 站点。浏览器按 ICE 协商结果选择可达路径。所有路径共用相同的账号授权、数据通道和文件校验。

网关在每轮协商中一次返回候选地址。Linux 网关启用 STUN 且有符合筛选条件的活动物理网卡时，才会提供首轮局域网协商。完整协商收集完成就应答，最长等待 4 秒。关闭 STUN 时，收集完本机候选即可应答。启用 STUN 后，无法访问发现服务的网卡可能要等约 2 秒超时。网关会等待其他网卡、IPv6 和可选 TCP 候选，避免只返回最先到达的 IPv4 地址。

| 账号服务环境变量 | 服务和模板参数 | 用途 |
| --- | --- | --- |
| `ARENA_PEER_INTERFACE` | `--peer-interface` | 指定一张必需的基础网卡，服务启动时须存在。省略时使用默认网卡筛选，普通有线和无线网卡可同时参与 |
| `ARENA_PEER_INTERFACES` | `--peer-interfaces` | 在基础网卡之外，按完整名称追加可选网卡。多个名称以英文逗号分隔，如 `wg0,tun1,tailscale0`。离线时跳过，上线后重新连接即可 |
| `ARENA_PEER_TAILSCALE=1` | `--peer-tailscale` | 兼容已有部署，等同于追加 `tailscale0`，可以与前两项合用 |

追加列表只接受每项 1 至 15 个英文字母、数字、点、下划线或短横线。勿使用空格、通配符、地址或空项。回环和容器网卡前缀 `lo`、`br-`、`veth`、`docker`、`virbr`、`podman` 禁止追加。默认筛选还排除 `tun`、`wg`、`tailscale` 前缀。只列出允许向已授权浏览器提供 ICE 候选的适配器。可选 TCP 监听仍限本机局域网私有 IPv4，UDP 支持 IPv4 和 IPv6。

在已部署的 Linux 服务器上，可直接编辑 `conf/accounts.env`，保留原有基础网卡与局域网 TCP 配置，重启 `arena-site-accounts`。使用模板时，把下方的网卡和局域网地址替换为本机实际值。`render.py` 会重写三个配置文件，每次重新渲染时都要传入想保留的选项。

```bash
python3 deploy/render.py "$SITE_HOST" "$TUNNEL_ID" \
  --peer-interface wlan0 --peer-interfaces wg0,tailscale0 --peer-tcp 192.168.1.20:17984
systemctl --user restart arena-site-accounts
```

当服务器在建连时实际选中了 `tailscale0` 的地址，左下角插头提示「已连接服务器 · Tailscale」。这里的直连指浏览器与服务器之间建立了 WebRTC 通道。启用配置本身不会触发提示。要判断 Tailscale 自身是否直连，在客户端运行 `tailscale ping <服务器名称>` 或 `tailscale status`。网络环境变化时底层可能使用中继，详见 [Tailscale 的连接类型](https://tailscale.com/docs/reference/connection-types)。

### 验证传输路径

1. 用有下载权限的账号打开「设置 → 资源中心」，在浏览器网络面板确认建连请求后没有 HTTP 资源请求。通过 WebRTC 统计检查候选连接和数据通道收发量。
2. 下载单文件和整包 ZIP，检查摘要与解压结果。将网页模型下载至「本机资源」，刷新后打开同一模型，确认复用本机副本。清空浏览器站点数据会删除这些副本。
3. 在独立测试浏览器中禁用 WebRTC，打开未缓存的资源，确认插头提示「已通过网站转发」且能下载。检查 `/api/account/channel/` 下的 WebSocket 返回 101，核对文件摘要。恢复 WebRTC 后可点击插头重试直连。
4. 工作空间用户打开设备列表，在可见卡片中拖动旋转。再次刷新时应复用同一账号的预览缓存。单击未安装的设备应出现资源中心对话框，取消后应能继续查看卡片。无工作空间权限的用户无法请求单独的轻量 GLB。
5. 访问工作空间时，可观察启动进度从页面、界面、连接协商、数据通道到目录就绪的变化。用户可以在加载停滞时重试。验证延迟和失败时请用独立浏览器上下文，仅模拟本次连接超时，避免中断在用会话。

## 检查与维护

```bash
cd ~/services/arena
systemctl --user is-active arena-site arena-site-accounts arena-site-gateway arena-site-tunnel
bin/compose ps
curl -fsS http://127.0.0.1:17980/api/v1/health
curl -fsS http://127.0.0.1:17983/api/account/session
curl -fsS http://127.0.0.1:17982/ready
```

- `arena-site` 管理数据库、仿真、资源和网页四个容器，Compose 项目名为 `arena-site`。Webots 使用独立用户和网络命名空间、虚拟 CAN 和后台渲染。禁止映射宿主 CAN、串口或 Docker 套接字。
- `arena-site-gateway` 在回环端口 17981 校验域名、HTTPS、请求来源和频率。所有请求交给 `arena-site-accounts` 的 17983 端口。账号服务故障时不会回退到无鉴权入口。
- `arena-site-accounts` 负责网页、账号权限、WebRTC 信令、直连端点和备用 WSS 通道。它按权限从内网 Resource Store 和回环地址 17980 的 Arena 读取数据，每次请求检查权限，传输期间定期复查。站点会话不会传给上游。共享工作空间的 PostgreSQL 只使用容器内 Unix 套接字。
- `arena-site-tunnel` 向 Cloudflare 建立出站连接，17982 是本机就绪探针。不要对外开放 17980 至 17983，勿将隧道指向原始资源服务。
- 修改网关后先执行 `nginx -t -p "$PWD/" -c conf/nginx.conf -e stderr`，再执行 `systemctl --user reload arena-site-gateway`。检查 `journalctl --user -u arena-site-gateway` 中是否有重载错误。
- 单独更新账号程序、资源清单或 `site/previews/` 下的预览后，执行 `systemctl --user restart arena-site-accounts`，已有数据连接会中断。更新网页时先传带版本的脚本和样式，最后替换 `site/web/index.html`，保留旧文件供尚未刷新的页面使用。从旧版网关升级时请刷新已打开的标签页。
- 升级旧站点前，先在旧版界面停止仍在服务器上运行的场景。备份后更新 app 目录的完整构建产物，执行 `systemctl --user restart arena-site`。重启不会重新导入已有数据库。避免执行 `down -v`。桌面端独立运行的 Webots 由其操作者维护。

### 备份与恢复

账号、权限和变更记录位于 `accounts/users.sqlite`。数据库使用 WAL，可在服务运行时单独备份。以下命令保留密码摘要，排除所有会话，并校验完整性。目标文件须为新文件。

```bash
cd ~/services/arena
umask 077
snapshot="backup/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$snapshot"
python3 deploy/backup_accounts.py "$snapshot/users.sqlite"
```

恢复账号时先停 `arena-site-accounts`，将整个 `accounts` 目录改名留存，包括 WAL 和 SHM 文件。新建 0700 的 `accounts` 目录，以 0600 权限恢复 `users.sqlite`，启动账号服务，核对管理员登录、待授权人数和下载权限。恢复会使所有设备重新登录。请核对备份日期之后的密码和授权变更。

项目与场景单独备份。暂停编辑并停止场景后，在同一终端执行以下命令。备份目录应仅运行用户可读。另行保留各版本的程序和模型包。

```bash
bin/compose exec -T db pg_dump -U arena -d arena -Fc > "$snapshot/arena.dump"
bin/compose exec -T db pg_restore --list < "$snapshot/arena.dump" >/dev/null
tar -C app -cf "$snapshot/robots.tar" assets/robots frontend/dist/assets/robots
```

还原时先在独立空库演练，数据库和机器人资源必须取自相同的备份。保护好私有备份，避免将历史项目或运行状态写入源码仓库。

## 站点目录与模板

这些文件记录现有站点所用的服务模板。目录固定为 `~/services/arena`。主机需要 Docker、Compose、Nginx、htpasswd、cloudflared、Python 3.11 或更高版本、OpenSSH、支持 vcan 和嵌套用户命名空间的 Linux。使用 systemd 用户服务，运行用户需已具备 Docker 权限和登出后继续运行的能力。

| 相对路径 | 内容 |
| --- | --- |
| app/ | 完整的 Arena 交付包，包含当前版前端、运行程序、模型定义、仿真与数据库快照 |
| conf/app.env | `ARENA_PORT=17980` 以及内网 `ARENA_RESOURCE_URL` |
| conf/compose.site.yaml | 站点容器资源限制和只读扩展挂载 |
| bin/compose | 始终使用上述环境和 Compose 项目名的命令入口 |
| docker/cli-plugins/ | 主机缺少全局 Compose 时放置对应插件 |
| access/ | 仅部署用户可读的 users.htpasswd 和独立命名隧道凭据 tunnel.json |
| site/web/ | 站点入口 index.html 以及 site-ui 和 site-app 中的 JS、CSS |
| site/previews/ | 单独生成的 WebP 封面与轻量设备 GLB，仅通过已授权的数据通道提供，位于网页目录之外 |
| bin/arena-accounts | 账号服务，单独构建和更新 |
| accounts/ | 私有 SQLite 账号库及运行中的 WAL 和 SHM 文件 |
| conf/accounts.env | 站点 HTTPS 来源、STUN 地址与可选的直连网卡和 TCP 监听地址 |
| deploy/ | 复制本目录的模板与渲染脚本 |
| addons/ | 只读的转换工具和实验运行依赖，见下文 |
| ~/.config/systemd/user/ | 站点服务模板以及单独安装的 arena-site-delivery.service |

### 构建站点

在与服务器兼容的 Linux 上从源码根目录执行。需安装 Go 1.26 或更新版本、C 编译器、Node.js、npm、Python 3 与支持 WebP 的 Pillow 9.1 或更新版本。把 `SITE_BUILD` 设为仓库以外的新暂存目录的绝对路径。先解压已发布的设备模型包，`DEVICE_MODELS` 指向包含八个 GLB 的目录。生成程序会逐一校验原始模型与 `deploy/resources/catalog.json` 一致。已有完整本地资源时可以使用默认路径。站点构建不会打包模型。常规 `npm run build` 仍用于本机开发和私有 Compose 交付。

```bash
mkdir -p "$SITE_BUILD"
(cd services/arena-accounts && go vet ./... && go test -race ./... && CGO_ENABLED=1 go build -trimpath -o "$SITE_BUILD/arena-accounts" .)
(cd frontend && npm ci && npm run build:site)
cp -a frontend/dist-site "$SITE_BUILD/web"
npm install --prefix "$SITE_BUILD/tools" --ignore-scripts --no-audit --no-fund --save-exact gltfpack@1.3.0
python3 deploy/site/previews.py "$SITE_BUILD/previews" \
  --models "${DEVICE_MODELS:-frontend/public/assets/devices}" \
  --gltfpack "$SITE_BUILD/tools/node_modules/.bin/gltfpack"
```

普通站点构建复用源码中的小型三维首帧。若设备几何或外观更新，可用以下命令重新生成首帧，同时为本地开发构建准备可交互预览。需要可供 Playwright 使用的 Chromium，可通过 `CHROMIUM_PATH` 指定。重新执行上面的站点预览生成命令，将新的 WebP 收入私有目录。轻量 GLB 无需加入 Git。

```bash
python3 deploy/site/previews.py frontend/src/downloads/device-previews --devices-only \
  --models "${DEVICE_MODELS:-frontend/public/assets/devices}" \
  --gltfpack "$SITE_BUILD/tools/node_modules/.bin/gltfpack"
node frontend/scripts/capture-device-posters.mjs
```

在服务器将站点程序安装到 `bin/arena-accounts`，将 web 和 previews 分别安装到 `site/web/` 和 `site/previews/`。账号服务启动时读取 `app/deploy/resources/catalog.json` 和封面目录，确保它们与已发布的资源版本一致。不要将封面、清单或大模型复制到网页目录，也不要把隧道入口指向 Compose 的未鉴权监听地址。

### 首次部署

准备镜像 `gkd-arena-webots:r2025a`、`nginx:1.27-alpine` 和 `postgres:16-alpine`。Compose 基础文件位于 app 目录。先通过内网资源服务补齐仿真资源。域名、独立命名隧道 ID 和凭据由部署者提供，不写入代码。`conf/app.env` 中指定 `ARENA_PORT=17980` 和 `ARENA_RESOURCE_URL`，后者为可直接访问的内网资源服务根地址。

仅在新站点首次创建管理员时执行下列初始化。迁移已有站点时直接使用现有 `xiayh` 的 bcrypt 记录，不改写原文件。导入仅针对站点所有者，不会自动授予其他旧账号访问权。

```bash
cd ~/services/arena
umask 077
mkdir -p access accounts
if test ! -e access/users.htpasswd; then
  htpasswd -cB -C 12 access/users.htpasswd xiayh
fi
bin/arena-accounts -owner-file access/users.htpasswd
```

用户名 `xiayh` 已预留。缺少管理员时服务拒绝启动。重复初始化无法覆盖现有账户。首次登录后旧密码摘要自动升级为 Argon2id。此后管理员和普通用户都使用站点改密，运行中的服务不会读取旧密码文件。旧文件只用于初始化，切勿通过重新启用旧登录入口恢复访问。

渲染配置、安装用户服务并验证隧道。

```bash
cd ~/services/arena
umask 077
python3 deploy/render.py "$SITE_HOST" "$TUNNEL_ID"
nginx -t -p "$PWD/" -c conf/nginx.conf -e stderr
cloudflared tunnel --config "$PWD/conf/tunnel.yml" ingress validate
mkdir -p "$HOME/.config/systemd/user"
install -m644 deploy/arena-site*.service "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now arena-site arena-site-accounts arena-site-gateway arena-site-tunnel
```

从外部检查 HTTPS 登录和注册页面返回 200。未登录读取 `/api/library/resources`、`/api/account/members` 和 `/api/v1/health` 应返回 401。即使是已登录的管理员，通过 HTTP 访问 `/api/library/resources`、`/api/v1/health`、`/assets/` 下的模型、`/previews`、`/browser-index` 和 `/device-previews/` 下的模型也应返回 404。健康检查在主机回环端口执行。登录后按上文验证直连下载，并确认退出登录后访问受限。普通用户的注册、授权、撤权、停用和恢复宜在独立测试库中验证。

### 独立容器仿真与站点扩展

以下 Webots 设置仅影响独立容器环境。托管网页的仿真在浏览器标签页中运行。

站点通过 `ARENA_WEBOTS_OMIT_VISUALS=1` 减少内存占用。仅对无界面、单机器人、无视觉传感器及外部引用的静态场景，在临时 PROTO 中跳过可明确识别的显示网格。保留原始 PROTO、碰撞体、物理参数和浏览器模型。需要完整 Webots 显示时移除此环境变量并重新创建容器。

`ARENA_TOOLS_DIR` 指向只读扩展目录。安装包应与容器 Python 和动态库的 ABI 匹配。

- `addons/bin` 包含本目录的 cad-python、experiment-python 和与容器兼容的 GNU timeout。使用 `ARENA_CAD_PYTHON`、`ARENA_EXPERIMENT_PYTHON` 选择两个解释器入口。
- `addons/arena/tools/preview` 包含 upload_cad.py、export_webots_model.py、webots_model.py。`addons/python` 放置 NumPy、OCP 及所需的 VTK 动态库，补充系统库位于 `addons/cad-lib`。
- `addons/arena/tools/navigation/obstacle_simulation.py` 使用 `addons/arena/doc/obstacle-map/experiment-v2` 的样本及权重。`addons/experiment-python` 放置 CPU 版 PyTorch、NumPy 和 SciPy。推演还需要授权的 RoboNav 离线模块及其依赖，位于 `addons/GKD.RoboNav/tools/obstacle_verifier`。可选的打包内核位于 `addons/GKD.RoboNav/target/obstacle-verifier/features.so`。推演前请停止物理仿真。第一次请求包含解释器和权重加载，服务端等待上限为 90 秒，复用进程的请求仍为 30 秒。

# Arena Agent

只在需要 SSH 调试的车载 NUC 上安装 Arena Agent。调试电脑打开 Arena 网页即可。电脑和 NUC 在同一局域网且可以互访时，优先使用下方的 TLS 直连，无需 Tailscale。只跑浏览器仿真可以跳过本文。

## 局域网直连

支持快速接入的版本在「设备 → NUC → 快速接入 → 自动安装」生成一次性文件。管理员在 Linux 或 macOS 调试电脑执行网页给出的命令，系统 SSH 传输文件，车端签发仅覆盖该 IP 的证书，调用本包的 install.py，验证服务并返回接入链接。也可以选单文件方式在 NUC 上执行。打开网页和下载文件不会连接 NUC。调试电脑无需安装服务。

自动流程需要 NUC 上的 Python 3.9+、OpenSSL、systemd、cgroup v2、bpftool 和直连 SSH。首次安装时会放行回环和这台调试电脑的一个 IP。换证或增加新 IP 会重启 Agent，请先结束调试。手动入口「添加或编辑 NUC → 证书与接入」可单独下载 arena-lan.py。两种方式都保留独立的程序管理和台架授权，详见 doc/vehicle-debug/nuc-access.md。以下手动方式适用于已有内部证书、代理或自定义网络规则的设备。

### 准备地址和证书

NUC 需安装 Linux、支持 `LoadCredential=` 的 systemd、Python 3 和 OpenSSH Server。SSH 服务须允许目标普通用户使用密码登录本机回环地址。监测 CAN 还需安装 `can-utils`，并提前准备好需要读取的接口。安装器不会更改 SSH 配置、设置 CAN 波特率或启动电控。

先确定调试电脑将使用的 NUC 地址。在 NUC 上准备包含所需中间证书的 PEM 证书链和对应私钥。浏览器必须信任签发机构，且证书的使用者备用名称（SAN）要覆盖所填地址。使用内部 CA 时，请通过管理员认可的渠道让调试电脑的浏览器信任该 CA。私钥只保留在 NUC 上，由 systemd 通过服务凭据加载，不要放入工程目录。

| 在设备库填写的地址示例 | 证书所需的 SAN | 浏览器检查地址 |
| --- | --- | --- |
| `192.168.1.20` | `IP:192.168.1.20` | `https://192.168.1.20:17904/health` |
| `fd10::2` | `IP:fd10::2` | `https://[fd10::2]:17904/health` |
| `robot.lan` | `DNS:robot.lan` | `https://robot.lan:17904/health` |

选择其中一种地址即可。使用主机名时，调试电脑要能将它解析到 NUC。证书只有 DNS 名称时，设备库也要填这个名称，直接填解析出的 IP 会导致证书校验失败。

### 在 NUC 上安装

在托管版「设备 → NUC → 快速接入 → 自动安装」的「Agent 安装包」中按 `uname -m` 选择压缩包。x86_64 使用 amd64，aarch64 使用 arm64。网页保存前自动校验压缩包。另行传到 NUC 后，可用 `sha256sum` 与网页给出的摘要核对。下例假设用户名为 robot。

`--tls` 安装完成时服务会立即启动，默认监听所有本机地址的 TCP 17904。**安装前先用防火墙将该端口限制到可信调试电脑或网段**，同时考虑 IPv4 和 IPv6。无需向调试电脑开放 SSH 端口。

```sh
sha256sum arena-agent-linux-amd64.tar.gz
tar -xzf arena-agent-linux-amd64.tar.gz
cd arena-agent-linux-amd64
sudo ./install.sh --user robot --tls /etc/arena-tls/cert.pem /etc/arena-tls/key.pem --check
sudo ./install.sh --user robot --tls /etc/arena-tls/cert.pem /etc/arena-tls/key.pem
```

先执行带 `--check` 的命令，检查安装参数、配置、SSH 主机公钥格式和 TLS 证书与私钥是否匹配。通过后再执行最后一行。预检不会安装服务、绑定端口或连接 SSH。证书有效期、浏览器信任和 SAN 匹配情况还需在调试电脑上确认。

如需调整下列选项，请在预检和安装时使用相同参数。

- 默认允许的**网页来源**只有 `https://arena.xiayh.com.cn`。Agent 在 WSS 握手时精确核对浏览器的 `Origin`，值为打开 Arena 的网页来源，包含协议、主机和非默认端口，省略路径和末尾斜杠。`--origin` 会替换默认列表，可重复指定。开发时如需同时保留正式站和本机网页，可追加 `--origin https://arena.xiayh.com.cn --origin http://127.0.0.1:15173`。仅回环开发地址允许 HTTP。
- Agent 只连接 NUC 本机的 SSH 服务，默认地址为 `127.0.0.1:22`。登录时，Agent 核对服务端提供的**主机公钥**与 `/etc/ssh/ssh_host_ed25519_key.pub` 是否一致。如 sshd 使用其他端口或主机密钥，用 `--ssh-port` 和 `--host-public-key` 指定对应端口和单个 SSH 服务端公钥文件。不要提供用户登录公钥或私钥。
- 默认允许监测的**总线**为 `can0,can1,can2`，可用 `--buses can0,can1` 缩小范围，或用 `--buses ''` 关闭 CAN 采集。

### 只监听一个局域网地址

若 NUC 有多块网卡且有稳定的局域网 IP，可在安装后编辑 `/etc/arena-agent/config.json`。将 `"listen": ":17904"` 改为以下一项，替换成 NUC 网卡实际持有的地址。保留 `"behindTLS": false` 和安装器写入的证书凭据路径。

- IPv4 用 `"listen": "192.168.1.20:17904"`。
- IPv6 用 `"listen": "[fd10::2]:17904"`。监听地址带端口，方括号不能省略。

保存配置后重启服务并检查状态。仅绑定一个地址仍需用防火墙限制可访问的来源。若该地址被重新分配，需更新监听地址。使用 IP 直连时，还需同步调整证书和设备库记录。

```sh
sudo systemctl restart arena-agent.service
systemctl status arena-agent.service
```

## 可选接入方式 · Tailscale Serve

如果两端已经使用 Tailscale，可选择这种方式。先确认调试电脑和 NUC 在 Tailscale 网络中互通并启用 Tailscale HTTPS。解压安装包后，首次安装时用下面两行替换上面的两条 `--tls` 命令。两种方式只选一种。

```sh
sudo ./install.sh --user robot --tailscale --check
sudo ./install.sh --user robot --tailscale
```

此时 Agent 仅在 NUC 的 `127.0.0.1:17905` 监听，由 [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) 提供 HTTPS 端口 17904。保留回环监听，设备库填写 Serve 输出的完整 DNS 名称和端口 17904。

## 连接和使用

1. 在调试电脑的浏览器访问对应的 HTTPS 检查地址。页面应显示 `Arena Agent v1`。如遇证书警告，请先检查证书链、有效期和 SAN，切勿跳过警告。此步骤只验证 HTTPS 可达，网页来源、SSH 和 CAN 需分别检查。
2. 在「设备 → NUC」添加设备，填写 IP 或主机名和 Agent 端口 17904，点「检查连接」。这一步只检查 WSS 通道，不发送 SSH 用户名或密码。若浏览器提示访问本地网络，核对网页来源后允许。若 HTTPS 可达但 WSS 失败，检查 Arena 站点的本地网络权限，并核对当前网页来源与 Agent 的 `origins`。
3. 确认连接目标后，填写 SSH 普通用户名和密码并保存。浏览器在当前站点和账号的 IndexedDB 中**明文保存 SSH 密码**。请只在可信个人电脑使用。退出 Arena 账号不会移除设备记录，在设备库删除设备或清除站点数据可移除密码。
4. 在「机器人」打开目标机器人，进入「组件」，在模块树中选择「车载 NUC」。选择已添加的设备，或直接新增。绑定以机器人定义和版本为准，各项目可复用。
5. 在项目「调试 → 车载 NUC」打开 SSH 终端或快捷指令。选择目标并点「连接 SSH」。若 WSS 正常但登录失败，检查允许的普通用户、回环 SSH 服务、主机公钥和登录凭据。登录后可按需打开终端。电机监测和 CAN 监视选择 NUC 数据来源后可共享连接。右键标签关闭。

浏览器通过 WSS 直接连接 NUC，登录信息不会发往 Arena 工作空间服务器。交互终端拥有该 SSH 账户本身的命令权限。监测工具仅通过登录后的 `candump -L` 读取帧。快捷指令只接受 `/etc/arena-agent/config.json` 中定义的 ID，默认提供系统负载、磁盘、内存和 CAN 接口查询。调试工具见 doc/vehicle-debug/README.md。

## 可选的车载程序管理

在「机器人 → 组件 → 车载 NUC → 车载程序」中读取已装版本、从服务器目录或本地签名包安装、选择当前版本和回滚。安装与选择都不会启动程序。程序管理默认关闭。旧版 1.1.1 安装包不具备此功能。先用 `./arena-agent --version` 确认安装包支持 `programs-v1`。

程序维护者单独生成 Ed25519 程序签名密钥，只将 `release public` 导出的公钥文件 program.pub 交给 NUC 管理员。第一次安装时为上述预检和安装指令同时加上 `--program-public-key ./program.pub`。已安装的设备在维护窗口使用以下命令，robot 必须是已经允许登录的普通用户。

```sh
sudo ./install.sh --upgrade --user robot --program-public-key ./program.pub --check
sudo ./install.sh --upgrade --user robot --program-public-key ./program.pub
```

安装器将该用户加入 programUsers，在 programPublicKey 固定公钥。重复升级保留已有用户，不自动轮换公钥。清空 programUsers 并重启服务可禁用管理。保持 DynamicUser=yes 和 StateDirectory=arena-agent。程序安装和版本选择独占 Agent，先退出该设备上的其他调试会话。

在已选版本旁点「现场准备」生成本地命令。管理员在 NUC 现场执行形如 `sudo /usr/local/bin/arena-agent --prepare-program heavy-left@1.0.0 --for-user bench` 的命令。它只复核所选程序、以独立普通账号解包并打印新目录。bench 不能是获准登录的 SSH 账号。回滚也需重新准备文件。网页不能执行这条命令。完整操作见 doc/vehicle-debug/programs.md。

## 可选的 Heavy 左臂台架

**默认关闭。** 仅支持 NUC 上另行准备的菜单 4 左臂台架，协议见 doc/vehicle-debug/heavy-bench.md。普通 SSH 调试和浏览器仿真都可以跳过此节。旧版 Agent 没有这项能力，添加配置前须确认程序版本支持该字段。

管理员需要分别设置登录授权和本地文件权限。

1. 在 /etc/arena-agent/config.json 增加 `"heavyLeftUsers": ["operator"]`。替换为获准的普通 SSH 用户名，必须已经列在 `users` 中，不能重复。省略或设为 `[]` 即关闭。重新加载服务配置前先确认台架已安全停用。
2. 使用专用非 root 台架账号和专用组 `arena-heavy`。台架账号持有目录 /run/arena-heavy，属组为 `arena-heavy`，权限为 `0750`。目录位于临时文件系统，重启后也需由管理员按同样的属主和权限准备。台架自行创建 /run/arena-heavy/terminal.sock，属组同上，权限为 `0660`。Agent 不创建、替换或启动该端点。
3. 仅为需要这项能力的 Agent 在 /etc/systemd/system/arena-agent.service.d/heavy-left.conf 添加下列配置，保留原服务的 `DynamicUser=yes` 和设备隔离。管理员重新加载 systemd 单元并重启 Agent 后生效。**网页登录账号不得加入该组，也不得拥有切换到台架账号、接管现场终端或修改服务配置的权限。** 交互式 SSH 仍具有登录账号自身的权限。

```ini
[Service]
SupplementaryGroups=arena-heavy
```

网页单独建立经 SSH 身份验证的 WSS 连接。登录回包中的 `heavyLeft: true` 只表示该账号获准访问。登录时 Agent 不查询台架，用户主动检查时才连接固定的本地套接字。该连接不接受终端、CAN 监视、快捷指令或升级流量。Agent 不执行台架命令，不访问设备。网页申请只能预留当前批次，必须由现场人员在 NUC 确认后才能启动。

每个连接独占一条本地流。一次性票据有效期为 100 毫秒，租约最长 500 毫秒。仅在本批次处于 `active`、四轴反馈未满 200 毫秒且目标在限位内时接受位置帧。释放可抢占在途请求，之后该连接只允许查询状态和保活。断开、超时或协议异常会关闭本地流，由台架撤销租约。Agent 不重试、不重放。只有台架逐轴回读后返回 `disabled` 才表示已确认四轴失能。断线、收到释放回执或 `unconfirmed` 时均需现场核实，重力轴有下落风险。

## 从网页更新

在「机器人 → 组件 → 车载 NUC」选择已绑定的设备并点「检查更新」。核对设备、系统架构和新旧版本后，点「安装并重启」。更新只更换 Arena Agent，服务配置、SSH 和电控程序保持原样。更新前关闭该设备其他 SSH 终端和监视会话。正在更新时请保持页面打开。

浏览器通过资源通道取得匹配的程序，校验 SHA-256 后通过已登录的独立 WSS 会话分块发送给 NUC。Agent 先用安装时固定的 Ed25519 公钥验证版本、架构、文件大小及摘要，拒绝降级、重复版本和其他签名来源。服务以非特权身份写入备用目录，候选程序监听成功并报告版本后才切换，启动失败时恢复上次运行版本。网页重连后核对实际版本，不会自动重新提交升级。

没有内置验签公钥或未启用更新的旧版本需先用正式安装包在 NUC 上执行一次 `sudo ./install.sh --upgrade`。保留现有配置和 TLS 设置，旧服务缺少状态目录时由安装器补上。手动升级前请确认运行的用户与服务配置满足本安装包的要求。迁移发行签名也需管理员重新安装可信包。

## 维护

```sh
systemctl status arena-agent.service
sudo systemctl restart arena-agent.service
sudo ./install.sh --upgrade
```

升级会中断会话并保留配置。若启用了 Tailscale，卸载时先撤销该端口上的 Serve 路由，再停用 `arena-agent.service`。避免重置其他服务的路由。`/health` 只表示 Agent 进程可达，SSH 登录、CAN 数据和电机物理动作需分别验证。

在源码的 `services/arena-agent` 目录执行 `./build.sh` 生成两个架构的包，或执行 `./build.sh amd64`。构建产物位于仓库根目录的 target/arena-agent。未提供签名密钥的开发包仅支持手动更新。正式构建在受信工作站将 ARENA_AGENT_SIGNING_KEY 设为独立私钥文件路径，执行 ./build.sh，生成两种架构的 .tar.gz 安装包、.bin 更新程序及 .json 签名清单。首次发行可用 `go run ./cmd/release init <新文件路径>` 在源码目录之外创建专用密钥。密钥须按私有文件保管和备份，后续版本沿用同一把密钥并递增 internal/release/release.go 中的版本号。

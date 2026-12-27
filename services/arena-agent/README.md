# Arena Agent

此程序只安装在需要 SSH 调试的 NUC 上。浏览器仿真无需安装 Agent。调试工具见 doc/vehicle-debug/README.md。

## 在 NUC 上安装

适用于 Linux、systemd、Python 3、OpenSSH Server。SSH 服务须允许目标普通用户使用密码登录本机回环地址。监测 CAN 还需安装 `can-utils`，并提前准备好需要读取的接口。安装器不会更改 SSH 配置、设置 CAN 波特率或启动电控。

在「设备 → NUC」的「Agent 安装包」中按 `uname -m` 选择压缩包。x86_64 使用 amd64，aarch64 使用 arm64。网页保存前自动校验压缩包。另行传到 NUC 后，可用 `sha256sum` 与网页给出的摘要核对。下例假设用户名为 robot。

```sh
sha256sum arena-agent-linux-amd64.tar.gz
tar -xzf arena-agent-linux-amd64.tar.gz
cd arena-agent-linux-amd64
sudo ./install.sh --user robot --tailscale --check
sudo ./install.sh --user robot --tailscale
```

使用 Tailscale 时，请先让访问网页的电脑和 NUC 加入可互通的网络，并启用 Tailscale HTTPS。Agent 只在 `127.0.0.1:17905` 监听，安装器通过 [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) 发布 HTTPS 端口 17904。网页中使用输出的完整 DNS 名称。

直接从局域网访问时，使用浏览器已信任、域名或 IP 与所填地址匹配的证书。此方式监听本机所有地址的 17904 端口，请仅向受信任的调试网开放。安装器使用 systemd 凭据加载证书和私钥。不要把私钥放入工程目录。

```sh
sudo ./install.sh --user robot --tls /etc/arena-tls/cert.pem /etc/arena-tls/key.pem --buses can0,can1,can2
```

默认仅允许 `https://arena.xiayh.com.cn`。开发时在安装命令后追加 `--origin https://arena.xiayh.com.cn --origin http://127.0.0.1:15173`。自定义来源会替换默认列表。可用 `--ssh-port` 修改本机 SSH 端口，用 `--host-public-key` 指定 SSH 服务端公钥。指定 `--buses ''` 关闭采集。

## 连接和使用

1. 在「设备 → NUC」添加设备，输入 NUC 地址、Agent 端口 17904、SSH 用户名和密码。浏览器提示访问本地网络时，请核对网页来源后允许。
2. 在「机器人」打开目标机器人，进入「组件」，在模块树中选择「车载 NUC」。选择已添加的设备，或直接新增。绑定以机器人定义和版本为准，各项目可复用。
3. 在项目「调试 → 车载 NUC」打开 SSH 终端或快捷指令。选择目标并点「连接 SSH」，登录后按需打开终端。电机监测和 CAN 监视选择 NUC 数据来源后可共享连接。右键标签关闭。
4. 浏览器在当前站点和账号的 IndexedDB 中明文保存 SSH 密码。请只在可信个人电脑使用。退出 Arena 账号不会移除设备记录，在设备库删除设备或清除站点数据可移除密码。

浏览器通过 WSS 直接连接 NUC。Agent 只连接该 NUC 的回环 SSH 服务，并核对配置的主机公钥。登录信息不会发往 Arena 工作空间或一体机。交互终端拥有该 SSH 账户本身的命令权限。监测工具仅通过登录后的 `candump -L` 读取帧。快捷指令只接受 `/etc/arena-agent/config.json` 中定义的 ID，默认提供系统负载、磁盘、内存和 CAN 接口查询。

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

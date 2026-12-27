# 车载程序管理

同一份程序只需签发一次。更新多台 NUC 时，在网页里逐台选择设备和版本即可。用本地文件安装时，程序包只从浏览器发给所选 NUC。也可以由管理员把签名包预置到服务器，之后从网页目录重复安装。

**当前为开发分支。** 已发行的 Arena Agent 1.1.1 不支持车载程序管理。安装过旧版 Agent 的设备需要一次现场升级和授权。发布网页、管理程序、启动程序分别进行。即便已经选定版本，网页也不会启动台架或操作机械臂。

## 日常操作

1. 打开「机器人 → 组件 → 车载 NUC」，确认绑定的是目标设备。先结束该设备上的网页 SSH、监测、台架和 Agent 更新会话。请在现场确认设备处于可维护状态。关闭网页不代表电机已失能。
2. 点「车载程序」右侧的「读取已装程序」。网页会临时登录，显示设备架构和已装版本。同一个程序的版本列在一起，标有「当前」的放在最上面。打开面板本身不会连接 NUC。
3. 有工作空间权限的站点管理员可以点「读取服务器目录」，从架构及签发者匹配的版本中选一个安装。也可以点「选择签名包」，同时选择一个 .json 清单和一个 .tar.gz 文件。此时只读清单，确认安装后才会校验文件并传输。
4. 在对话框核对设备名、地址、程序标识、目标版本和签发者指纹。签发者指纹是所信任公钥的 SHA-256 前 16 字节。点「确认安装」。完成后，原先选定的版本保持不变。
5. 需要使用新版本时，点「设为当前」。要恢复上一次选定的版本，点该版本旁的「回滚」。若从未切换过，列表里没有回滚项。安装顺序和版本号大小都不会决定回滚目标。
6. 在当前版本旁点「现场准备」，输入独立的现场运行账号。把生成的命令交给 NUC 现场管理员执行。只有这一步会为该账号产生一个新的工作目录。**目录准备完成后仍未启动任何车载程序。** 后续操作按具体程序的现场规程执行。

切换或回滚不会改变任何已解包目录和现有进程。要使用切换后的版本，请重新准备并核对输出目录。遇到断线或「尚未确认设备版本」时，先点「读取已装程序」。网页不会自动重发写入。

## 第一次配置

签发工作站须安装 Go 1.26。在仓库的 services/arena-agent 目录执行下面的命令。私钥只在可信工作站生成和保管，需单独备份。选用新的目录，不要沿用 Arena Agent 自身升级的签名密钥。

```sh
umask 077
mkdir -p "$HOME/arena-program-signing"
go run ./cmd/release init "$HOME/arena-program-signing/program.key"
go run ./cmd/release public "$HOME/arena-program-signing/program.key" > "$HOME/arena-program-signing/program.pub"
```

将 program.pub 通过可信管理渠道交给现场管理员，核对公钥来源。不要向 NUC、浏览器、服务器或 GitHub 传送 program.key。后续签发不需要重新生成密钥。

现场需要支持 `programs-v1` 的 Agent 安装包。开发分支可用 `env -u ARENA_AGENT_SIGNING_KEY ./build.sh amd64` 构建手动安装包，ARM64 设备把 amd64 换成 arm64。输出在仓库根目录 target/arena-agent。开发安装包未启用 Agent 自身在线升级，请不要用它替换需要保留正式在线更新能力的生产安装。正式安装包由维护者另行签发。

在 NUC 解压目录执行 `./arena-agent --version`，确认输出中有 `programs-v1`。下面以原有的普通 SSH 用户 robot 为例，program.pub 放在解压目录。预检会检查配置和 SSH 主机公钥。升级时 TLS 由 systemd 在启动服务时加载。正式执行前请留出维护时间，重启 Agent 会中断调试连接。

```sh
sudo ./install.sh --upgrade --user robot --program-public-key ./program.pub --check
sudo ./install.sh --upgrade --user robot --program-public-key ./program.pub
```

首次安装在 services/arena-agent/README.md 的局域网 TLS 或 Tailscale 安装命令末尾加上 `--program-public-key ./program.pub`，预检也使用相同参数。普通升级省略该选项时保留原配置。已有公钥与新公钥不一致时，安装器会停止，由管理员单独安排密钥迁移。

管理员也可以编辑 /etc/arena-agent/config.json。programPublicKey 为程序公钥文件中的 64 位小写十六进制文本，programUsers 是 users 中获授权的普通 SSH 用户名列表。清空 programUsers 即关闭。重启服务后生效。这个权限独立于 heavyLeftUsers，安装程序不会开通机械臂调试权限。

## 签发一个版本

由程序维护者在可信工作站上完成。先核对打包内容，排除密钥、账号、日志和不属于该设备的配置。下面假设已导出的私有包位于 $HOME/arena-programs/Heavy-Left-NUC.tar.gz，确认内容可跨架构运行后才可选 any。含原生程序时按目标选 amd64 或 arm64。示例标识和版本为 heavy-left 和 1.0.0。

```sh
cd services/arena-agent
go run ./cmd/release program-sign "$HOME/arena-program-signing/program.key" heavy-left any 1.0.0 \
  "$HOME/arena-programs/Heavy-Left-NUC.tar.gz" "$HOME/arena-programs/Heavy-Left-NUC.json"
```

这一步只读取归档、计算摘要并签发清单。工具不会运行包内代码或覆盖已有清单。把生成的 .json 和原 .tar.gz 一起交给操作者即可。需要在服务器复用时，由管理员按 doc/ci.md 的「车载程序预置」一次性发布整份目录。服务器没有预置包时可以照常使用本地签名包。

- 程序标识长 2 到 64 个字符，以小写字母开头，余下允许小写字母、数字和连字符。版本为三段数字，每段 0 到 999999，不带多余前导零。每个标识和版本在一台设备上只能安装一次。修改程序或标定需要新版本。
- 使用单个 gzip 压缩的 tar 文件，只能包含相对路径的普通文件和目录，最多 1024 项。拒绝符号链接、硬链接、设备节点和路径穿越。顶层 program.json 和 program.tar.gz 供 Agent 使用。只保留属主执行位。压缩包及解压后的内容分别最多 320 MiB。最多保留 256 个已装版本。大包请预留上传临时文件、归档、解包和现场准备所需的磁盘空间。
- 服务器检查格式、大小和摘要。Agent 按本地公钥独立校验签名、架构和内容。申请安装前，网页会重新读取同一程序的已装记录。提交后再读回核对。程序包无权提供运行命令、目标账号或安装目录。

## 在现场准备文件

网页中生成的命令形如下面一行。仅在需要准备文件时由现场管理员在 NUC 执行。bench 是预先建立的现场账号示例。不得使用 root、网页 SSH 用户或与其共用 UID 的账号。

```sh
sudo /usr/local/bin/arena-agent --prepare-program heavy-left@1.0.0 --for-user bench
```

管理员程序从固定配置和 /var/lib/arena-agent/programs 读取已选版本。版本号不符、签名或摘要不符会停止。它用独立账号重新解包，在 /var/lib/arena-prepared 下生成新的私有目录，输出完整路径。旧目录不会被覆盖。准备后要核对程序版本、目标车辆、标定和现场条件。Heavy 的启动授权和停止回读见 doc/vehicle-debug/heavy-bench.md。

## 连接和故障处理

- **未开放管理**。核对安装包是否支持 programs-v1、systemd 状态目录、programUsers 和 programPublicKey。普通 SSH 登录成功不代表程序管理已经开放。
- **NUC 正忙**。退出使用这台 Agent 的其他网页会话，再重新读取。程序管理独占当前 Agent，无法检测独立于 Agent 运行的本地进程。不要根据空闲提示推断台架或车辆状态。
- **安装被拒绝**。核对签名来源、目标架构、版本是否已存在、归档格式、剩余空间与库存上限。程序清单只表示已登记的版本，选用和准备时还会重新验证归档。
- **传输中断**。未提交的临时文件会在断开后清理，服务意外退出时在下次启动清理。提交后如果没有收到最终确认，重新读取清单后再决定下一步。

### 通道约定

程序管理沿用已配置的 WSS 和本机 SSH 登录。获准用户的 ready 包含 programs 和 programSigner。首个非 ping 请求确定本次连接用途。只接受 program.list、program.install、program.commit、program.activate、program.rollback 和保活，禁止混入 SSH 终端、快捷指令、监视、台架或 Agent 升级。安装申请带完整签名清单。浏览器用 16 KiB 二进制帧传输，每累计 256 KiB 或到达末尾等待累计字节数确认。提交、选用与回滚都需明确给出 id、version。通道没有启动、执行和任意路径读写命令。

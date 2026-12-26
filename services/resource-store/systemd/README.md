# 在 Linux 上使用 systemd 用户服务

只需解压与主机架构匹配的离线包。程序通过 systemd 用户服务运行，无需 Docker、Go 或数据库。服务只读挂载资源目录，发布与回滚使用同一账户在服务进程外执行。主机需支持用户命名空间和 systemd 文件系统隔离。

## 首装

先核对压缩包的 SHA-256，再解压到临时目录。下列命令适用于首次安装，使用 Bash，在解压出的 `resource-store/` 目录内执行。旧版包缺少 `systemd/` 时，可从源码复制该目录。把示例 IP 换成一体机真实的局域网地址。仅限本机访问时填写 `127.0.0.1`。

```bash
set -eu
umask 077
root="$HOME/services/resource-store"
version=$(./resource-store version)
[[ "$version" =~ ^[a-zA-Z0-9][a-zA-Z0-9._+-]*$ ]]
unit="$HOME/.config/systemd/user/resource-store.service"
test ! -e "$unit" && test ! -L "$unit" || exit 1
mkdir -p "$HOME/services" "$HOME/.config/systemd/user"
mkdir "$root"
mkdir -p "$root/releases/$version"
install -m 0755 ./resource-store "$root/releases/$version/resource-store"
ln -s "releases/$version" "$root/current"
mv store inbox "$root/"
printf 'STORE_LISTEN=192.168.1.20:8090\n' > "$root/service.env"
if test -f "$root/store/catalog.json"; then
  "$root/current/resource-store" verify -data "$root/store" -all
fi
systemd-analyze --user verify ./systemd/resource-store.service
install -m 0644 ./systemd/resource-store.service "$unit"
systemctl --user daemon-reload
systemctl --user enable --now resource-store.service
systemctl --user is-active resource-store.service
loginctl show-user "$USER" -p Linger
```

开机自动运行且登出后保持在线需要 `Linger=yes`。若未启用，由有权限的用户为该服务账户执行 `loginctl enable-linger "$USER"`。服务每次启动读取 `~/services/resource-store/service.env`。可设置 `STORE_LISTEN`、`STORE_LIMIT`、`STORE_RESERVE_MIB` 和 `STORE_ALLOWED_ORIGINS`，修改后执行 `systemctl --user restart resource-store`。建议在路由器上固定分配该 IP，避免地址变化后客户端找不到服务。端口仅应允许可信网络访问，网页和下载接口无需认证。

## 日常管理

在一体机上执行。当前程序位于 `current/`，资源位于 `store/`，待发布内容位于 `inbox/`。管理命令默认使用当前目录下的 `store/`，更改过预留值时请在发布命令上同步传入 `-reserve-mib`。

```bash
cd "$HOME/services/resource-store"
systemctl --user status resource-store --no-pager
journalctl --user -u resource-store -n 30 --no-pager
./current/resource-store list
./current/resource-store verify -all
```

浏览器访问 `http://一体机地址:8090/`，检查 `/readyz` 应为 200。空库在首次发布前会返回 503。把准备好的 `catalog.json` 和 `objects/` 放入 `inbox/release/`，在服务根目录执行以下命令。发布时会保留历史内容，下载服务无需重启。

```bash
./current/resource-store publish -from inbox/release -dry-run
./current/resource-store publish -from inbox/release
./current/resource-store list
```

回滚资源时，用列表中的完整清单摘要执行 `./current/resource-store rollback -revision FULL_CATALOG_SHA256`。更新程序时只需将新二进制文件放入新的 `releases/版本号/` 目录，更新 `current` 软链接并重启服务。先等进行中的下载结束，再重启。保留 `store/`、`inbox/` 与 `service.env`，升级后核对 `/readyz` 和版本号。旧程序可能无法识别新字段。跨版本升级前备份数据目录，回退旧程序时配套使用该版本的数据备份。仅回退资源可使用新版程序的 rollback 命令。

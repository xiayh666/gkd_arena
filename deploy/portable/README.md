# GKD Arena · Webots 仿真

## 在线使用

在已部署的 HTTPS 站点打开 `/register` 创建账号，或从 `/login` 登录。新用户默认等待授权。管理员 `xiayh` 可以在「用户管理」中开通浏览资源、下载资源或使用工作空间的权限，也可以收回权限或停用账号。

「设置 → 资源中心」提供资源库和本机资源。下载文件或整包 ZIP 选择「资源库」，供网页预览的模型保存在当前账号的浏览器缓存里。拥有工作空间权限的用户可以编辑共享项目。账号管理、部署和备份见源码仓库的 `deploy/site/README.md`。

新版站点优先通过 WebRTC 直连一体机，失败时使用同域 WSS。在线项目的 Webots 窗口在浏览器所在电脑启动，首次需在已准备好模型、程序和 Webots 的 Linux 源码目录执行 `./arena desktop install`，详见源码的 `doc/vehicle-debug/README.md`。下文适用于本机独立 Compose 包。

## 本机资源中心

在浏览器打开 `/settings/resources?tab=local` 管理本机资源。使用场景、机器人、设备等预览时也可在当前位置调出资源中心，确认后只下载缺失的文件。已下载的模型保存在当前浏览器，切换项目可以复用。

## 仿真主机资源

精简包首次启动前在解压目录的 .env 写入 `ARENA_RESOURCE_URL=http://一体机地址:8090`，换成实际可达的地址。执行 `docker compose up -d`，打开 http://127.0.0.1:17900/settings/resources?target=server ，点击「一键补齐」。启动依赖安装后服务自动运行，其他资源可按需下载。完整包已有资源可直接离线使用。部署、续传和发布说明见 deploy/resources/README.md。

在 Linux x86_64 上解压，进入 gkd-arena，运行

```bash
docker compose up -d
```

打开 http://127.0.0.1:17900 。选择 heavy 或 infantry，点击「启动 Webots」，等待物理仿真运行、设备就绪及电控程序运行。Heavy 的操作入口是「底部状态栏 → 打开遥控器 → 末端示教」。先预览，再接管、解锁和执行。Webots R2025a 在后台运行，画面和操作都通过网页提供。

需要 Docker Engine、Compose 2.17+ 和支持 vcan、嵌套用户命名空间的 Linux 内核。首次启动需要获取 PostgreSQL 16 Alpine 和 Nginx 1.27 Alpine，仿真镜像从包内构建。无需在宿主安装 Webots、编译器、Python、Node.js 或 Rust。

- 查看启动进度用 docker compose ps，查看后端日志用 docker compose logs --tail 60 arena。
- 端口被占用时在同目录 .env 中写入 ARENA_PORT=18900，然后重新启动并访问新端口。
- 若场景启动失败，检查主机 vcan 模块、用户命名空间和 AppArmor 策略。不要挂载真实 CAN、串口或 Docker 套接字。
- 先在页面点击「停止 Webots」，再运行 docker compose down。保留数据卷，不要使用 down -v。升级包请备份后执行 docker compose up -d --build。
- 数据库只在空卷恢复业务快照。模型修改保存在 assets/robots 和 frontend/dist/assets/robots，需允许容器 UID 1000 写入。备份时一并保存。数据库备份命令如下。

```bash
docker compose exec -T db pg_dump -U arena -d arena -Fc > arena-backup.dump
```

仅供可信环境使用。包内含私有电控二进制及业务数据，请勿上传 Git。Web 服务只绑定本机回环地址，数据库只用私有 Unix 套接字。仿真容器为非 root，丢弃全部宿主能力。为支持 Bubblewrap 在嵌套命名空间挂载独立 procfs，使用定制 seccomp 及 systempaths=unconfined，放宽了 Docker 默认系统路径屏蔽。不要运行不可信的模型、插件或电控。

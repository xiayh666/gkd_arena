# GKD Arena · Webots 仿真

## 资源包下载中心

精简包首次启动前在解压目录的 .env 写入 `ARENA_RESOURCE_URL=http://一体机地址:8090`，换成实际可达的地址。执行 `docker compose up -d`，打开 http://127.0.0.1:17900/resources ，点击「一键补齐」。启动依赖安装后服务自动运行，其他资源可按需下载。完整包已有资源可直接离线使用。部署、续传和发布说明见 deploy/resources/README.md。

在 Linux x86_64 上解压，进入 gkd-arena，运行

```bash
docker compose up -d
```

打开 http://127.0.0.1:17900 。选择 heavy 或 infantry，点击启动场景，等待物理仿真运行、设备就绪及电控程序运行。Heavy 的操作入口是「运行状态 → 遥控器 → 末端示教」。先预览，再接管、解锁和执行。Webots R2025a 在后台运行，画面和操作都通过网页提供。

需要 Docker Engine、Compose 2.17+ 和支持 vcan、嵌套用户命名空间的 Linux 内核。首次启动需要获取 PostgreSQL 16 Alpine 和 Nginx 1.27 Alpine，仿真镜像从包内构建。无需在宿主安装 Webots、编译器、Python、Node.js 或 Rust。

- 查看启动进度用 docker compose ps，查看后端日志用 docker compose logs --tail 60 arena。
- 端口被占用时在同目录 .env 中写入 ARENA_PORT=18900，然后重新启动并访问新端口。
- 若场景启动失败，检查主机 vcan 模块、用户命名空间和 AppArmor 策略。不要挂载真实 CAN、串口或 Docker 套接字。
- 先在页面停止场景，再运行 docker compose down。保留数据卷，不要使用 down -v。升级包请备份后执行 docker compose up -d --build。
- 数据库只在空卷恢复业务快照。模型修改保存在 assets/robots 和 frontend/dist/assets/robots，需允许容器 UID 1000 写入。备份时一并保存。数据库备份命令如下。

```bash
docker compose exec -T db pg_dump -U arena -d arena -Fc > arena-backup.dump
```

仅供可信环境使用。包内含私有电控二进制及业务数据，请勿上传 Git。Web 服务只绑定本机回环地址，数据库只用私有 Unix 套接字。仿真容器为非 root，丢弃全部宿主能力。为支持 Bubblewrap 在嵌套命名空间挂载独立 procfs，使用定制 seccomp 及 systempaths=unconfined，放宽了 Docker 默认系统路径屏蔽。不要运行不可信的模型、插件或电控。

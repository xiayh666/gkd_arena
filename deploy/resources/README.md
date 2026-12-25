# Arena 资源服务

## 一体机

在可信局域网中安装 Docker Compose。解压资源服务包，进入 arena-store 目录，执行 `docker compose up -d`。静态资源只读，默认监听 8090。请限制局域网访问。服务本身不提供认证和 TLS，请勿直接向互联网开放。浏览器访问 http://一体机地址:8090/catalog.json 检查清单。

## 使用端

在软件包的 gkd-arena 目录创建 .env，将 ARENA_RESOURCE_URL 设置为一体机地址，例如 `ARENA_RESOURCE_URL=http://192.168.1.20:8090`。不要使用 localhost 指代另一台机器。执行 `docker compose up -d`，打开 http://127.0.0.1:17900/resources ，点击「一键补齐」。启动需要普通场地和部署配置引用的机器人，设备依赖自动加入。下载完成后 Arena 自动启动，进入「项目」使用。下载器需对资源文件夹有写权限，默认 UID/GID 1000，可用 ARENA_RESOURCE_UID、ARENA_RESOURCE_GID 调整。未安装的可选资源在下载中心单独下载。

## 发布

执行前准备好私有部署文件，并在 frontend 执行 npm run build。以下命令在 Arena 仓库根目录运行。

```bash
python3 tools/resource_store.py .resource-store
cp .resource-store/catalog.json deploy/resources/catalog.json
python3 tools/package_compose.py --software-only /tmp/arena-software.tar.gz
```

资源取自现有发布白名单，分离 GLB、OBJ、STL 和 BIN，保留 PROTO、世界文件、索引和贴图。发布前检查导入模型与装配方案是否可分发。把 .resource-store 里的 objects 和 catalog.json 同步到一体机的 store 目录，保留旧对象供旧软件使用。仓库内也可以使用 docker compose -f deploy/resources/compose.yaml up -d，默认挂载 .resource-store。客户端只信任软件随附的清单，新增包或升级版本需要同步发布客户端清单及对应的模型定义。下载仅恢复已定义资源，不修改数据库。

每个文件通过 SHA-256 校验后才替换目标，已存在的不同版本保留为 .arena-backup-摘要。断点写入 .arena-part，失败或重启后再次点击下载即可续传。本地资源按原路径共享，无需联网就能使用。请先停止正在使用待更新资源的场景。

本地开发时另开终端，执行 `ARENA_RESOURCE_DEV=1 ARENA_RESOURCE_URL=http://一体机地址:8090 python3 deploy/resources/client.py`。Vite 代理本地 17901，预览文件写入 frontend/public。开发环境仍需原来的 Arena 服务。运行 `python3 -B -m unittest discover -s deploy/resources` 验证下载器。

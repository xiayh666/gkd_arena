# GKD Arena 协作入口

- 首先读取 doc/handoff/CURRENT.md，开发和验证方式见 README.md 与 doc/ci.md。
- 本项目独立于 `../gkd_terminal` 和 `../GKD.RoboCtrl`。终端只经网络契约接入；本机终端启动是可选联调功能，由 terminal_project 配置，服务器模式使用 --no-terminal。
- 保留所有未提交和未跟踪成果，不reset/clean，不擅自提交或推送。旧路径兼容链接仍被历史生成资源使用，不得随意删除。
- 官方引擎保持原版二进制，通过适配器控制；Rust逻辑选手端承载多身份，不启动大量Unity客户端替代。
- 不新增修改相邻RoboCtrl控制源码、原生算法、看门狗或构建设置；已有例外不构成继续修改授权。
- 原生电控仅经既有隔离入口，各机器人独立user/network namespace与设备端点；仅正式终端租约链路操控，不直接访问宿主真实CAN/串口。
- `.runtime`是私有状态。不读取输出、复制或提交API key、terminal secret、join-key、硬件token。
- 改动后验证涉及模块并更新交接与专题；区分进程运行、链路在线、原生有力和真实物理效果，未验收项明确标记。

- 前端窗口统一遵循 `doc/frontend/window-style.md`，以当前新建组件窗口为参考：桌面紧凑分列布局、稳定尺寸与内容滚动、克制圆角及Material状态反馈。

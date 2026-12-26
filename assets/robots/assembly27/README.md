# heavy 总装模型

## 当前 1.0.6 实机映射

左臂 can0 的 1–4 号反馈为 0x011、0x013、0x015、0x017。右臂 5–8 号暂用偶数地址。车轮在 can1。当前标定流程见 doc/heavy-step-update/real2sim.md。

## 历史 1.0.2 配置

当时专用电控版本为 **1.0.2**，入口定义 `configs/robots/assembly27.json`。
`assembly27-1.0.0.json`、`assembly27-1.0.1.json` 保留旧版本部署兼容；新版本使用独立 `controllers/heavy` 程序。

每条机械臂的电机顺序为：

| 关节 | 型号 | 左臂仿真端点 | 右臂仿真端点 |
| --- | --- | --- | --- |
| 基座 | DM_J4310 | can1 / 1 | can1 / 5 |
| 肩部 | DM_J8009P | can1 / 2 | can1 / 6 |
| 肘部 | DM_J4310 | can1 / 3 | can1 / 7 |
| 腕部 | DM_J4340 | can1 / 4 | can1 / 8 |

单臂四个、双臂八个。另有四个 DJI_M3508 车轮占位配置，加两个云台仿真占位驱动，组件列表共十四个电机。
中央云台 yaw/pitch 为独立机构，不计入双臂八个驱动，实际型号未知，当前采用 DJI_GM6020 仿真占位。

STL 有 1,188 个几何连通块，但没有零件名、关节约束、电机型号或接线信息。
两套重复的 57 mm 壳体和约 98 mm 壳体用于估计基座、肩和肘的安装位置；
腕部与前臂连成同一几何块，腕轴及网格分界是按末端区域估算的，尚未独立识别出 4340 外壳。
GLB 和 PROTO 使用相同的四级关节层级；网页全模型保留 5,299,668 个三角面。Webots 使用独立显示 LOD（约 179 万面），逐连通零件处理、保留小件，包围尺寸变化≤0.2 mm；此指标不代表全表面误差。显示简化不改变质量和碰撞，机械臂临时限位 ±0.8 rad、pitch ±1.2 rad。电机默认联网音效已关闭，避免启动等待远程 WAV。
几何分组与局部坐标见 `model.json`，质量、碰撞体、轴心和限位尚未按实机标定；仿真运动验收见 `doc/heavy-control/verification.md`。

## 仿真电机配置

达妙型号复用浮点速度编解码器，控制帧基址为 `0x200`，速度为小端 float32，
显式使能后接受速度指令；反馈包含位置、速度及力矩。当前不支持达妙 MIT 或位置速度模式。
协议格式依据厂家使用手册的公开转录：
[4310](https://damiao.enactic.ai/en/products/hardware/dm-j4310-2ec-v1.1/)、
[8009P](https://damiao.enactic.ai/en/products/hardware/dm-j8009p-2ec-v1.0/)、
[4340](https://damiao.enactic.ai/en/products/hardware/dm-j4340-2ec-v1.0/)。

CAN 拓扑按用户确认分为三路：can0 底盘、can1 双臂、can2 云台。双臂共用 can1；
左臂 ID 1..4、右臂 ID 5..8、反馈 MST_ID 0x11..0x18 为仿真分配，实际电机 ID 尚未核对。
速度上限暂设 2 rad/s；反馈映射范围采用位置 ±12.5 rad、速度 ±30 rad/s，
力矩分别为 4310 ±10、8009P ±54、4340 ±27 N·m，均作为开发假设记录，未核对实机固件配置。
模型 reduction=1 表示使用输出端坐标，不代表三个型号的真实齿轮减速比均为 1。
车轮 observer 只读 can0；heavyctrl 仅在 Arena 私有命名空间使用虚拟 CAN 和 operator PTY，禁止宿主直接运行。

## 重建

在工作树根目录执行，Python 环境需有 NumPy、SciPy、Pillow、fast-simplification（可放在 `.local/device-cad` 环境）：

```bash
python3 tools/robots/import_assembly27.py /home/arena/gkd/gkd_arena/27总装.STL
npm --prefix frontend run build
cargo build --offline -p arena-runtime --example register_robot
python3 tools/database/local.py run -- target/debug/examples/register_robot infantry assembly27-local configs/robots/assembly27.json --refresh
```

注册操作更新公开机器人库与新实例模板，不修改已有场景文档或其固定版本。
新增关节集合时应提升机器人版本；不要复用已有数据库版本强改其关节清单。
加载新部署定义需要按 `./arena` 入口重启主服务。只读页面验收：

```bash
node frontend/tests/browser/robots/assembly27-check.mjs
```

原始总装 STL、生成的分件 STL、GLB、边线和预览图保留本机，按用户要求不提交大型资源。
分享或在其他机器重建时，需要另外提供原始 `27总装.STL`。


## 1.0.3 云台归属修正

pitch 改为整套前方发射机构（枪管、摩擦/供弹部件、随动支架）和相机；
yaw 保留旋转上支架、pitch 电机固定侧和轴承支撑。下方箱体、固定电机壳、
底座和连接件回归 chassis。pitch 轴心改为两侧同轴安装件的 CAD 坐标
(297.649, 484.5106, 323.6419) mm；yaw 轴线保持 X/Z 不变。
分件名单固定在 `tools/robots/heavy-gimbal-parts.json`，绑定原 STL 的 SHA256。
这仍是 STL 几何推断，未取得原 CAD 装配约束或实机标定。

默认生成器输出到 `1.0.3/model/` 和 `heavy-1.0.3.glb`，保留原 1.0.2 文件及快照。
使用 `python3 tools/robots/verify_heavy_gimbal.py` 校验全模型、零位姿态、
云台归属及双臂/车轮原始网格不变。当前 heavy 场景的 heavy-1 已显式切换到
1.0.3，保留原位姿及程序选择；其他场景引用不自动更新。

## 1.0.4 临时移除 yaw

执行 `python3 tools/robots/fix_heavy_yaw.py` 从 1.0.3 派生固定云台支架。
移除 yaw HingeJoint、电机和位置传感器，原 yaw 视觉节点改名 gimbal_mount，
固定在底盘；pitch 层级、几何、零位不变。GLB 顶点/索引二进制块逐字节保留，
Webots 复用 1.0.3 显示网格。配置共13电机：底盘4、双臂8、pitch1，三路CAN保留。
新版本使用 simulation-no-yaw.json，原1.0.3及其两轴配置保留以便恢复。
注册定义为 configs/robots/assembly27-1.0.4.json；当前 heavy-1 已切换到此版本。

## 当前库只保留最新版

按用户要求，heavy 库仅保留 1.0.5；部署定义统一为 `configs/robots/assembly27.json`，
不再为每次模型调整另存机器人版本。旧版条目已通过机器人删除接口移除，当前场景不变。
`1.0.3/model/` 是最新 PROTO 仍引用的本地网格/生成中间资源，
不是额外注册的机器人版本；保留它避免破坏当前模型。
重建使用 `import_assembly27.py 原始STL` 后运行 `fix_heavy_yaw.py`，
最后登记 `configs/robots/assembly27.json --refresh`。历史段落中的版本定义路径已撤销。

## 当前机械配置

最新且唯一注册的 heavy 为每臂三轴、共11电机。4340腕部尚未设计完成，已去掉
电机/关节定义，将原网格合回肘部；yaw暂时固定，pitch保留。
底盘按用户确认使用麦克纳姆轮，斜辊45°接触与运动学同步配置。
当前说明与验证入口以 `doc/heavy-control/current.md` 为准。
重建在 `fix_heavy_yaw.py` 后追加 `remove_heavy_wrists.py`，只登记最终定义。

当前基座同步带修正：电机固定底盘，距肩部下方输出轴108 mm，输出轴带动肩部支架；禁止再用电机壳中心当远端转轴。速比尚未测量。重建三步骤保持不变；verify_heavy_belt.py/check_heavy_belt.py 验证完整几何和真实Webots运动归属，登记工具读取 component_parts 关联固定电机与输出网格。

最新正式定义为heavy 1.0.6。新版STEP导入后运行 tools/robots/build_heavy_detachable.py，生成12轴、双腕电磁接口及旁置独立头部。详细重建与验证见 doc/heavy-step-update/、doc/heavy-control/current.md。旧1.0.3→1.0.5管线仅重建历史中间模型，不可覆盖当前部署。

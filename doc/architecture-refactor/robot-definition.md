# 机器人接入与复用

接入已有设备类型的新机器人时，先在机器人定义里提供型号、版本、模型、硬件、接口和程序，再由当前工程或目录引用。型号和版本定位定义，实例 ID 定位场景中具体的设备和遥控租约。同一份定义可以对应多个实例。目录合并按型号和版本更新每个匹配实例，保留各自的实例 ID 和运行时通道配置。

## 通用能力

- crates/arena-config/src/lib.rs 定义 RobotDefinition。crates/arena-runtime/src/catalog.rs 只投影公开字段。已有数据库未声明 operator_profile 时兼容旧布局。
- frontend/src/robots/robot-definition.ts 的 robotKey 统一生成定义键。resolveRobot 接收生效定义、可选的 PROTO 配置和已加载的网格信息，输出部件、外观、网格关联和控制能力。显式空关联保留为空。
- frontend/src/robots/robot-materials.ts 创建独立显示材质，禁止修改缓存模型。Webots 颜色默认用编辑器 sRGB 通道，原生线性 glTF 可声明 color_encoding 为 linear。网格覆盖优先于部件覆盖和源色。标签由机器人页面绘制，项目场景不插入文字标签。

## 新车型示例

下面的片段放在模型生成器输出的 editor.json 的 visual 对象内。节点名须与 GLB 中的部件及其网格匹配。没有自定义标签也能生成外观列表。

```json
{
  "nodes": ["platform", "basket"],
  "part_names": {"platform": "车架"},
  "components": {"basket": {"name": "货篮", "kind": "assembly"}},
  "color_encoding": "srgb"
}
```

组件可声明 assembly、camera、video。旧模型沿用节点名约定。组件标签只表达几何分组，设备和协议仍由硬件配置提供。

机器人定义顶层 operator_profile 可选 chassis_gimbal 或 dual_arm。它描述现有遥控通道协议。dual_arm 仅适用于与当前双臂协议、关节命名及运动学兼容的机型。该字段不提供任意机械臂的运动学求解，也不会自动提供 Heavy 实机入口。旧配置保留历史回退。新增协议需要专用适配及测试。

## 回归

在 frontend 运行 npm test -- robot-definition RobotDetails RobotControl robot-materials。通用性样例使用 carrier，覆盖同一颜色、部件、命名、选择、覆盖及控制布局。工作树根目录运行 cargo test --offline -p arena-config -p arena-runtime 检查目录和实例。仅配置文件验证不足以证明实际设备可控。

## 从零重建 Infantry 的验收基准

以匿名新型号和空项目开始，禁止复制 Infantry 定义、目录记录、编辑器清单或专用导入脚本。允许把现有配置作为独立验收对照，不能在建车过程中读取。记录每一步输入及人工补录字段。分两档测试，第一档只给 STL 或 GLB 几何，第二档给包含关节和物理定义的 Webots PROTO 及其网格依赖。现有电控可执行文件与标定值作为另列的运行输入，不能声称由几何生成。

1. 通过通用入口导入模型，配置部件层级、10 个关节的轴和限位、碰撞、质量和四轮接触参数，生成预览与运行资源。
2. 关联 10 个电机，填写型号、地址、方向、传动比和零偏。配置 IMU、遥控器、CAN、串口及程序挂载。重启后重新读取，逐字段核对。
3. 仅用平台界面创建第二个实例，检查外观与组件标签、编辑隔离、程序启动、反馈和正式租约控制，验证车轮、云台、摩擦轮与拨弹机构各自响应，释放后确认控制结束。

## 关节与电机

机器人目录和编辑器通过 model_preview::visual 读取静态 PROTO。robot_joints.rs 分开解析每个 HingeJoint 的直接设备和轴参数，避免把下级电机挂到上级被动转轴。无驱动转轴在组件中只读展示。带驱动转轴要求 RotationalMotor 和同名加 _sensor 后缀的 PositionSensor 配对。模板、含糊或重复的标识不自动绑定。

创建电机时优先匹配未占用的同名关节，也接受 _motor 后缀。仅剩一个可选轴时自动填入，有多个候选时支持手选。型号、地址、方向、传动比和零偏仍由用户核对。硬件定义省略 joints 时按电机出现顺序去重派生，显式列表保持原样。新增绑定扩展列表前校验模型设备。Heavy 的双臂示教和运动学仍通过专用控制能力接入。

Infantry 10 轴和 Heavy 12 轴通过已有模型对照，Heavy 1.0.7 显示网格使用与编辑器一致的 Shape 标识。尚未完成从空项目重建 Infantry。现有流程仍需要模型预览清单和机器人定义，未从裸 STL 推断运动副，也不处理轴承内部细节。

## 从静态 PROTO 离线建车

在仿真工作树运行。使用独立的 PROTO 和相对路径引用的网格，保留原目录结构。文件名必须和 PROTO 声明一致，目标定义与同名 .editor.json 必须尚未存在。支持静态 Robot、Solid、Pose、Transform、Group 和零初始位置的 HingeJoint。需要编辑颜色或自动关联的 Shape 应有唯一 DEF 名和可编辑的 baseColor。该工具只处理可信的本地输入。

```bash
python3 -m pip install -r tools/preview/requirements.txt
python3 tools/preview/import_proto.py models/Rig.proto configs/robots/rig.json --name rig
ARENA_WEB_DIST=frontend/public cargo run --offline -p arena-runtime --example register_robot -- --check configs/robots/rig.json
```

首条 pip 命令建议在虚拟环境中执行。导入生成内容寻址的 GLB、边线、预览清单和空硬件定义，默认版本 1.0.0，命令及采样超时均为 50 ms。检查模式校验定义与资源指纹，输出 joints、hinges 和 joint_meshes，不连接数据库。正式注册前按部署流程构建前端，确保资源进入 frontend/dist。注册使用已有 register_robot PROJECT LIBRARY DEFINITION.json 入口，目标工程必须已存在。

版本首次注册时，省略 joints 会保留电机顺序并追加模型中发现的驱动轴。Shape 归属最近的关节端点，子关节单独计算。显式网格选择（包括清空）优先。未推断电机型号、总线、地址、零偏、轮地参数或程序。草稿未配好前不用于运行场景。

匿名测试只使用改名的 Infantry PROTO 及其网格。离线检查发现 10 个驱动轴，其中 7 个有显示网格。friction_left、friction_right 和 trigger 的端点 children 为空。另以空硬件定义验证首台电机和 CAN 接口的配置及 JSON 往返。尚未在空 PostgreSQL 工程完成注册、网页重载及整车控制验收。

## 网页装配流程（2026-12-23）

机器人页面的按钮和空白处右键菜单进入同一向导。按命名、选择模型、核对关节、接口、组件、外观、程序顺序进行。命名页保留仅创建空白草稿，机器人卡片右键保留完整复制。核对关节后点击「创建并配置接口」才写入数据库。写入时同时创建只读 default 和可编辑 assembly，后四步共用 RobotDetails 和原有自动保存。返回目录保留已创建的机器人。结束装配只关闭向导，未完成部署的草稿仍不加入场景模板。

GET /api/v1/robot-models 列出 assets/robots 下带预览清单和已构建 GLB 的静态模型，部署时可通过 ARENA_ROBOT_MODELS 指定目录。POST /api/v1/robots 的 model 使用该目录的相对标识，与 source 互斥。仅复用模型文件，不继承设备、总线、程序和运行参数。重载依赖原模型和预览仍在原位置。新外部模型须先按上节生成预览并构建前端，当前不支持网页上传裸 STL。

临时 PostgreSQL 验证了模型列表、建车、10 轴及空硬件、可编辑方案和目录重载。本机 Firefox 验证到核对关节，未提交测试机器人。后四步的整车配置及仿真运行还未完成端到端验收。

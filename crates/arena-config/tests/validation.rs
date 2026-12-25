use arena_config::{RobotDefinition, load};
use serde_json::json;
use std::{
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

fn definition() -> serde_json::Value {
    json!({"config_version":1,"id":"sentry","model":{"prototype":"Fixture.proto"},
        "can_buses":["can0"],"serial_ports":["imu"],"programs":[
            {"id":"native","command":["/bin/sleep","60"],"critical":true},
            {"id":"aim","command":["/bin/sleep","60"],"depends_on":["native"]}]})
}

fn validate(value: serde_json::Value) -> anyhow::Result<()> {
    serde_json::from_value::<RobotDefinition>(value)?.validate()
}

// 一个机器人允许多个有依赖关系的业务程序，且不要求裁判身份。
#[test]
fn multi_program_robot_without_referee_is_valid() {
    validate(definition()).unwrap();
}

// 配置拼写错误应立即拒绝，而不能被静默忽略。
#[test]
fn unknown_fields_are_rejected() {
    let mut value = definition();
    value["progrmas"] = json!([]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("unknown field")
    );
}

// 配置版本和程序重名均会破坏运行契约，必须在启动前拒绝。
#[test]
fn unsupported_version_and_duplicate_program_are_rejected() {
    let mut value = definition();
    value["config_version"] = json!(2);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("config_version")
    );
    let mut value = definition();
    value["programs"][1]["id"] = json!("native");
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("duplicate program")
    );
}

// 未知依赖和循环依赖都不能让程序启动器无限等待。
#[test]
fn unknown_dependencies_and_cycles_are_rejected() {
    let mut value = definition();
    value["programs"][1]["depends_on"] = json!(["missing"]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("unknown dependency")
    );
    let mut value = definition();
    value["programs"][0]["depends_on"] = json!(["aim"]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("dependency cycle")
    );
}

// 故障恢复必须有非零退避和有限重试次数。
#[test]
fn restart_policy_requires_positive_bounds() {
    let mut value = definition();
    value["programs"][1]["restart"] = json!({"mode":"on_failure","max_retries":0,"backoff_ms":100});
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("restart requires")
    );
}

// 声明顺序不决定依赖顺序；软件栈可以先写上层程序。
#[test]
fn dependency_declaration_order_is_irrelevant() {
    let mut value = definition();
    value["programs"].as_array_mut().unwrap().reverse();
    validate(value).unwrap();
}

// 防止设备名称冲突和超过 Linux CAN 接口名称上限。
#[test]
fn duplicate_devices_and_oversized_can_names_are_rejected() {
    let mut value = definition();
    value["serial_ports"] = json!(["can0"]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("duplicate device")
    );
    let mut value = definition();
    value["can_buses"] = json!(["can_interface_name_too_long"]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("Linux limit")
    );
}

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "arena-config-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&path).unwrap();
        let fixture = Self(path);
        fixture.write(
            "platform.json",
            json!({"config_version":1,"manager_bind":"127.0.0.1:0","scene":"scene.json"}),
        );
        fixture.write(
            "scene.json",
            json!({"config_version":1,"id":"debug","robots":[
            {"id":"a","definition":"robot.json"},{"id":"b","definition":"robot.json"}]}),
        );
        fixture.write("robot.json", definition());
        std::fs::write(fixture.0.join("Fixture.proto"), "# fixture").unwrap();
        fixture
    }
    fn write(&self, name: &str, value: serde_json::Value) {
        std::fs::write(self.0.join(name), serde_json::to_vec(&value).unwrap()).unwrap();
    }
    fn load(&self) -> anyhow::Result<arena_config::LoadedPlatform> {
        load(self.0.join("platform.json"))
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn host_scheduling_requires_known_targets_and_bounded_priority() {
    // Host policy cannot silently target another instance or request an unbounded RT priority.
    let fixture = Fixture::new();
    for requests in [
        json!({"unknown":{"native":{"mode":"auto"}}}),
        json!({"a":{"unknown":{"mode":"auto"}}}),
        json!({"a":{"native":{"mode":"realtime","priority":0}}}),
        json!({"a":{"native":{"mode":"realtime","priority":21}}}),
        json!({"a":{"native":{"mode":"normal","cpu_affinity":[1,1]}}}),
        json!({"a":{"native":{"mode":"normal","cpu_affinity":[1024]}}}),
    ] {
        fixture.write("platform.json", json!({"config_version":1,"manager_bind":"127.0.0.1:0","scene":"scene.json","scheduling":requests}));
        assert!(fixture.load().is_err());
    }
    fixture.write(
        "platform.json",
        json!({"config_version":1,"manager_bind":"127.0.0.1:0","scene":"scene.json",
        "scheduling":{"a":{"native":{"mode":"auto"}},"b":{"native":{"mode":"normal"}}}}),
    );
    assert_eq!(
        fixture.load().unwrap().platform.scheduling["a"]["native"].priority,
        10
    );
}

// 相对引用按各文件位置解析，同一机器人定义可复用且不冒充运行状态。
#[test]
fn file_graph_is_resolved_without_starting_processes() {
    let fixture = Fixture::new();
    let loaded = fixture.load().unwrap();
    assert_eq!(loaded.robots.len(), 2);
    assert!(loaded.robots[0].prototype.is_absolute());
    let status = loaded.status();
    assert!(!status.scene.physics_running);
    assert!(!status.scene.competition_enabled);
    assert!(
        status
            .scene
            .robots
            .iter()
            .all(|r| !r.programs_running && !r.devices_ready)
    );
}

// 重复实例标识会混淆资源所有权，必须在加载时拒绝。
#[test]
fn duplicate_instances_are_rejected() {
    let fixture = Fixture::new();
    fixture.write(
        "scene.json",
        json!({"config_version":1,"id":"debug","robots":[
        {"id":"a","definition":"robot.json"},{"id":"a","definition":"robot.json"}]}),
    );
    assert!(
        fixture
            .load()
            .unwrap_err()
            .to_string()
            .contains("duplicate robot instance")
    );
}

// 缺失资源不能推迟到设备或进程已启动之后才报错。
#[test]
fn missing_model_is_rejected() {
    let fixture = Fixture::new();
    std::fs::remove_file(fixture.0.join("Fixture.proto")).unwrap();
    assert!(
        fixture
            .load()
            .unwrap_err()
            .to_string()
            .contains("required file")
    );
}

// 未实现认证前禁止把管理 API 暴露到全部网卡。
#[test]
fn non_loopback_management_bind_is_rejected() {
    let fixture = Fixture::new();
    fixture.write(
        "platform.json",
        json!({"config_version":1,"manager_bind":"0.0.0.0:17900","scene":"scene.json"}),
    );
    assert!(fixture.load().unwrap_err().to_string().contains("loopback"));
}

// 保留系统设备名、根就绪路径和过大重试间隔必须在创建环境之前拒绝。
#[test]
fn unsafe_device_names_and_readiness_paths_are_rejected() {
    let mut value = definition();
    value["serial_ports"] = json!(["ptmx"]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("reserved")
    );
    let mut value = definition();
    value["can_buses"] = json!(["lo"]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("loopback")
    );
    for path in ["/work", "/run", "/work/../etc/ready", "/etc/ready"] {
        let mut value = definition();
        value["programs"][0]["ready_file"] = json!(path);
        assert!(
            validate(value)
                .unwrap_err()
                .to_string()
                .contains("ready_file")
        );
    }
    let mut value = definition();
    value["programs"][0]["restart"] =
        json!({"mode":"on_failure","max_retries":2,"backoff_ms":18446744073709551615u64});
    assert!(validate(value).is_err());
}

// 显式软件挂载不能把宿主设备树或系统根带入机器人环境。
#[test]
fn host_device_mounts_and_parent_traversal_are_rejected() {
    for source in ["/", "/dev", "/proc", "/sys", "/run"] {
        let mut value = definition();
        value["read_only_mounts"] = json!([{"source":source,"target":"/opt/robot/resources"}]);
        assert!(
            validate(value)
                .unwrap_err()
                .to_string()
                .contains("host device/system")
        );
    }
    let mut value = definition();
    value["read_only_mounts"] = json!([{"source":"/usr","target":"/opt/robot/../dev"}]);
    assert!(
        validate(value)
            .unwrap_err()
            .to_string()
            .contains("parent traversal")
    );
}

// Docker镜像引用与接口声明在启动前校验，旧配置保持原生执行默认值。
#[test]
fn execution_environment_and_interfaces_are_validated() {
    let mut value = definition();
    value["programs"][1]["execution"] = json!({"kind":"docker_image","image":"alpine:3.21"});
    value["programs"][1]["purpose"] = json!("navigation");
    value["programs"][1]["interfaces"] = json!(["can0", "imu"]);
    validate(value.clone()).unwrap();
    value["programs"][1]["execution"]["image"] = json!("--privileged");
    assert!(validate(value.clone()).is_err());
    value["programs"][1]["execution"]["image"] = json!("alpine:3.21");
    value["programs"][1]["interfaces"] = json!(["host-can0"]);
    assert!(validate(value).is_err());
    let parsed: RobotDefinition = serde_json::from_value(definition()).unwrap();
    assert_eq!(
        parsed.programs[0].execution,
        arena_config::Execution::Native
    );
}

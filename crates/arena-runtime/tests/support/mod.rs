#![allow(dead_code)]
use arena_core::RuntimeStatus;
use arena_robot_runtime::{Options, SceneRuntime};
use serde_json::{Value, json};
use std::{
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

pub struct Fixture {
    pub root: PathBuf,
}
impl Fixture {
    pub fn new(programs: Value, robots: usize) -> Self {
        let root = std::env::temp_dir().join(format!(
            "arena-supervision-test-{}",
            arena_robot_runtime::generation()
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let fixture = Self { root };
        std::fs::create_dir(fixture.root.join("assets")).unwrap();
        std::fs::write(
            fixture.root.join("Fixture.proto"),
            "# configuration test fixture",
        )
        .unwrap();
        fixture.write(
            "platform.json",
            json!({"config_version":1,"manager_bind":"127.0.0.1:0","scene":"scene.json"}),
        );
        fixture.write("scene.json", json!({"config_version":1,"id":"debug","robots":(0..robots).map(|i| json!({"id":format!("robot-{i}"),"definition":"robot.json"})).collect::<Vec<_>>()}));
        fixture.write("robot.json", json!({"config_version":1,"id":"fixture","model":{"prototype":"Fixture.proto"},
            "can_buses":["can0","can1"],"serial_ports":["imu","referee"],
            "read_only_mounts":[{"source":fixture.root.join("assets"),"target":"/opt/robot/assets"}],"programs":programs}));
        fixture
    }
    pub fn write(&self, name: &str, value: Value) {
        std::fs::write(self.root.join(name), serde_json::to_vec(&value).unwrap()).unwrap();
    }
    pub fn asset(&self, name: &str, script: &str) {
        std::fs::write(self.root.join("assets").join(name), script).unwrap();
    }
    pub fn manager(&self) -> SceneRuntime {
        SceneRuntime::new(
            arena_config::load(self.root.join("platform.json")).unwrap(),
            Options {
                worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
                log_filter: "info".into(),
                log_json: false,
                state_directory: self.root.join("state"),
            },
        )
    }
    pub fn work(&self, status: &RuntimeStatus, robot: &str) -> PathBuf {
        let generation = &status
            .scene
            .robots
            .iter()
            .find(|r| r.instance_id == robot)
            .unwrap()
            .isolation
            .as_ref()
            .unwrap()
            .generation;
        self.root
            .join("state/debug")
            .join(generation)
            .join(robot)
            .join("work")
    }
    pub fn diagnostic(&self) -> String {
        fn walk(path: &Path, result: &mut String) {
            if path.is_dir() {
                for entry in std::fs::read_dir(path).unwrap().flatten() {
                    walk(&entry.path(), result);
                }
            } else if path.extension().is_some_and(|s| s == "log") {
                result.push_str(&format!(
                    "\n{}: {}",
                    path.display(),
                    std::fs::read_to_string(path).unwrap_or_default()
                ));
            }
        }
        let mut result = String::new();
        walk(&self.root, &mut result);
        result
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

pub fn status(manager: &SceneRuntime) -> RuntimeStatus {
    manager.shared.lock().unwrap().status.clone()
}
pub fn wait(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if condition() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert!(condition(), "condition did not become true before deadline");
}
pub fn start(manager: &mut SceneRuntime, fixture: &Fixture) {
    if let Err(error) = manager.start() {
        panic!("{error:#}{}", fixture.diagnostic());
    }
}

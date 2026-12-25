use arena_config::load;
use serde_json::{Value, json};
use std::path::PathBuf;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "arena-project-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir(&path).unwrap();
        let fixture = Self(path);
        fixture.write(
            "machine.json",
            json!({"config_version":1,"manager_bind":"127.0.0.1:17900",
            "project":"project.json","libraries":{"local":"library.json"}}),
        );
        fixture.write("project.json",json!({"config_version":1,"id":"demo","active_scene":"test",
            "scenes":{"test":"scene.json"},"robots":{"vehicle":{"library":"local","robot":"rig","version":"1.0.0"}}}));
        fixture.write(
            "scene.json",
            json!({"config_version":1,"id":"test","robots":[{"id":"a","robot":"vehicle",
            "programs":["observer"],"program_environment":{"observer":{"MODE":"scene"}}}]}),
        );
        fixture.write(
            "library.json",
            json!({"config_version":1,"id":"local","robots":[
            {"robot":"rig","version":"1.0.0","definition":"robot.json"}]}),
        );
        fixture.write(
            "robot.json",
            json!({"config_version":1,"id":"rig","version":"1.0.0",
            "model":{"prototype":"Rig.proto"},"programs":[
                {"id":"native","command":["/bin/sleep","60"],"critical":true},
                {"id":"observer","command":["/bin/sleep","60"],"depends_on":["native"]},
                {"id":"unused","command":["/bin/sleep","60"]}]}),
        );
        std::fs::write(fixture.0.join("Rig.proto"), "#VRML_SIM R2025a utf8\n").unwrap();
        fixture
    }
    fn write(&self, path: &str, value: Value) {
        std::fs::write(self.0.join(path), serde_json::to_vec(&value).unwrap()).unwrap();
    }
    fn change(&self, path: &str, update: impl FnOnce(&mut Value)) {
        let mut value = serde_json::from_slice(&std::fs::read(self.0.join(path)).unwrap()).unwrap();
        update(&mut value);
        self.write(path, value);
    }
    fn load(&self) -> anyhow::Result<arena_config::LoadedPlatform> {
        load(self.0.join("machine.json"))
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// A portable project pins versions; scene program selection includes its dependency closure.
#[test]
fn pinned_library_and_scene_program_configuration() {
    let fixture = Fixture::new();
    let platform = fixture.load().unwrap();
    let programs = &platform.robots[0].definition.programs;
    assert_eq!(
        programs.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["native", "observer"]
    );
    assert_eq!(programs[1].environment["MODE"], "scene");
    fixture.change("library.json", |v| {
        v["robots"][0]["version"] = json!("2.0.0")
    });
    assert!(
        fixture
            .load()
            .unwrap_err()
            .to_string()
            .contains("not installed")
    );
}

// Version aliases, library mismatches and path/hardware overrides must fail before processes start.
#[test]
fn invalid_library_identity_and_scene_overrides_are_rejected() {
    let fixture = Fixture::new();
    fixture.change("robot.json", |v| v["version"] = json!("2.0.0"));
    assert!(
        fixture
            .load()
            .unwrap_err()
            .to_string()
            .contains("identity/version")
    );
    fixture.change("robot.json", |v| v["version"] = json!("1.0.0"));
    fixture.change("scene.json", |v| {
        v["robots"][0]["definition"] = json!("robot.json")
    });
    assert!(
        fixture
            .load()
            .unwrap_err()
            .to_string()
            .contains("pinned robot reference")
    );
    fixture.change("scene.json", |v| {
        v["robots"][0].as_object_mut().unwrap().remove("definition");
        v["robots"][0]["hardware"] = json!({});
    });
    assert!(fixture.load().is_err());
}

// Invalid program choices cannot silently fall back to running every program in the robot definition.
#[test]
fn program_selection_and_environment_targets_must_exist() {
    let fixture = Fixture::new();
    fixture.change("scene.json", |v| {
        v["robots"][0]["programs"] = json!(["missing"])
    });
    assert!(fixture.load().is_err());
    fixture.change("scene.json", |v| {
        v["robots"][0]["programs"] = json!(["native"])
    });
    assert!(
        fixture
            .load()
            .unwrap_err()
            .to_string()
            .contains("unselected program")
    );
}

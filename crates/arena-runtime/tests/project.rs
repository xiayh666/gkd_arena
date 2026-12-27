mod support;
use arena_runtime::project::{Instance, Save};
use arena_runtime::{Command, Operations};
use serde_json::json;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use support::Fixture;
fn service(f: &Fixture) -> Operations {
    Operations::new(
        arena_config::load(f.root.join("platform.json")).unwrap(),
        arena_robot_runtime::Options {
            worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
            state_directory: f.root.join("state"),
            log_filter: "info".into(),
            log_json: false,
        },
    )
}
async fn complete(o: &Operations, command: Command) {
    let op = o.submit(command).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        let op = o.operation(&op.id).unwrap();
        if op.state == arena_core::OperationState::Completed {
            break;
        }
        assert_ne!(
            op.state,
            arena_core::OperationState::Failed,
            "{:?}",
            op.message
        );
        assert!(Instant::now() < end);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}
// 草稿校验/保存不影响运行，重载只在停止后生效，重启后仍能读取保存内容。
#[tokio::test]
async fn saved_scenes_are_separate_from_running_configuration() {
    let f = Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    let o = service(&f);
    let workspace = o.workspace().unwrap();
    assert_eq!(workspace.id, "debug");
    assert_eq!(workspace.templates[0].key, "fixture");
    let initial = o.scene_document("debug").unwrap();
    let mut draft = initial.document.clone();
    draft.robots.push(Instance {
        id: "added".into(),
        template: "fixture".into(),
        model_revision: None,
        translation_m: [1., 2., 3.],
        yaw_rad: 0.5,
        roll_rad: 0.,
        pitch_rad: 0.,
        scale: [1.; 3],
        programs: Some(vec!["controller".into()]),
    });
    o.validate_scene("second", draft.clone()).unwrap();
    assert_eq!(o.status().scene.robots.len(), 1);
    draft.id = "second".into();
    let saved = o
        .save_scene(
            "second",
            Save {
                revision: None,
                document: draft.clone(),
            },
        )
        .unwrap();
    assert_eq!(o.workspace().unwrap().scenes.len(), 2);
    assert_eq!(o.status().scene.id, "debug");
    complete(&o, Command::Start).await;
    assert!(
        o.load_scene("second")
            .unwrap_err()
            .to_string()
            .contains("stop")
    );
    complete(&o, Command::Stop).await;
    o.load_scene("second").unwrap();
    assert_eq!(o.status().scene.id, "second");
    assert_eq!(o.status().scene.robots.len(), 2);
    assert_eq!(o.workspace().unwrap().loaded_revision, saved.revision);
    complete(&o, Command::Start).await;
    assert!(o.status().scene.robots.iter().all(|r| r.programs_running));
    complete(&o, Command::Stop).await;
    let reopened = service(&f);
    assert_eq!(
        reopened
            .scene_document("second")
            .unwrap()
            .document
            .robots
            .len(),
        2
    );
    assert_eq!(reopened.status().scene.id, "debug");
}
// 冲突、未知引用、重复实例及非法路径在写入前失败，公开文档不包含程序环境。
#[test]
fn scene_validation_conflicts_and_public_projection() {
    let f = Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"],"environment":{"TEST_PRIVATE_VALUE":"must-not-be-exported"}}]),
        1,
    );
    let o = service(&f);
    let initial = o.scene_document("debug").unwrap();
    let text = serde_json::to_string(&initial).unwrap();
    assert!(!text.contains("must-not-be-exported"));
    assert!(!text.contains("environment"));
    let mut draft = initial.document.clone();
    draft.robots[0].translation_m = [2., 0., 0.];
    let saved = o
        .save_scene(
            "debug",
            Save {
                revision: Some(initial.revision.clone()),
                document: draft.clone(),
            },
        )
        .unwrap();
    assert_ne!(saved.revision, initial.revision);
    assert!(
        o.save_scene(
            "debug",
            Save {
                revision: Some(initial.revision),
                document: draft.clone()
            }
        )
        .unwrap_err()
        .to_string()
        .contains("conflict")
    );
    draft.robots.push(draft.robots[0].clone());
    assert!(o.validate_scene("debug", draft.clone()).is_err());
    draft.robots.pop();
    draft.robots[0].template = "unknown".into();
    assert!(o.validate_scene("debug", draft).is_err());
    assert!(o.scene_document("../escape").is_err());
    assert_eq!(o.scene_document("debug").unwrap().revision, saved.revision);
}

// 工程多个scene共享固定版本引用，保存覆盖层不修改源工程或源scene。
#[test]
fn project_scene_keys_and_pinned_robot_references() {
    let f = Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"]}]),
        0,
    );
    let mut robot: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    robot["version"] = json!("1.0.0");
    f.write("robot.json", robot);
    f.write("library.json",json!({"config_version":1,"id":"test","robots":[{"robot":"fixture","version":"1.0.0","definition":"robot.json"}]}));
    f.write("project.json",json!({"config_version":1,"id":"example","active_scene":"main","scenes":{"main":"scene.json","spare":"spare.json"},"robots":{"fixture-ref":{"library":"test","robot":"fixture","version":"1.0.0"}}}));
    f.write("platform.json",json!({"config_version":1,"manager_bind":"127.0.0.1:0","project":"project.json","libraries":{"test":"library.json"}}));
    for (file, id) in [("scene.json", "primary"), ("spare.json", "practice")] {
        f.write(
            file,
            json!({"config_version":1,"id":id,"robots":[{"id":"robot-a","robot":"fixture-ref"}]}),
        );
    }
    let original = std::fs::read(f.root.join("spare.json")).unwrap();
    let o = service(&f);
    let workspace = o.workspace().unwrap();
    assert_eq!(workspace.id, "example");
    assert_eq!(workspace.loaded_scene, "main");
    assert_eq!(workspace.scenes.len(), 2);
    assert_eq!(workspace.templates[0].key, "fixture-ref");
    let doc = o.scene_document("spare").unwrap();
    let mut changed = doc.document;
    changed.robots[0].yaw_rad = 1.;
    o.save_scene(
        "spare",
        Save {
            revision: Some(doc.revision),
            document: changed,
        },
    )
    .unwrap();
    o.load_scene("spare").unwrap();
    assert_eq!(o.status().scene.id, "practice");
    assert_eq!(std::fs::read(f.root.join("spare.json")).unwrap(), original);
}

// 保存后被其他编辑者更新时，指定旧revision的加载必须失败，不能悄悄启动新内容。
#[tokio::test]
async fn loading_an_exact_revision_rejects_intervening_edits() {
    let f = Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    let o = service(&f);
    let before = o.scene_document("debug").unwrap();
    let mut draft = before.document.clone();
    draft.robots[0].translation_m = [3., 4., 0.];
    let after = o
        .save_scene(
            "debug",
            Save {
                revision: Some(before.revision.clone()),
                document: draft,
            },
        )
        .unwrap();
    assert!(
        o.load_scene_revision("debug", Some(&before.revision))
            .unwrap_err()
            .to_string()
            .contains("revision conflict")
    );
    assert_eq!(o.workspace().unwrap().loaded_revision, before.revision);
    o.load_scene_revision("debug", Some(&after.revision))
        .unwrap();
    assert_eq!(o.workspace().unwrap().loaded_revision, after.revision);
}

// 普通物体经校验、保存、重新打开和加载保留；不能与机器人重名。
#[test]
fn primitive_objects_round_trip_with_scene() {
    let f = Fixture::new(json!([{"id":"controller","command":["/usr/bin/true"]}]), 1);
    let o = service(&f);
    let initial = o.scene_document("debug").unwrap();
    let mut draft = initial.document;
    draft.objects=vec![serde_json::from_value(json!({"id":"crate","geometry":{"kind":"box","size_m":[1,2,3]},"translation_m":[4,5,1.5],"yaw_rad":0.25,"color":"#806040","mass_kg":12})).unwrap()];
    let saved = o
        .save_scene(
            "debug",
            Save {
                revision: Some(initial.revision),
                document: draft.clone(),
            },
        )
        .unwrap();
    assert_eq!(saved.document.objects[0].mass_kg, Some(12.));
    let reopened = service(&f);
    let document = reopened.scene_document("debug").unwrap();
    let store = arena_runtime::project::ProjectStore::new(
        &arena_config::load(f.root.join("platform.json")).unwrap(),
        &f.root.join("state"),
    )
    .unwrap();
    let loaded = store.validate("debug", &document.document).unwrap();
    assert_eq!(loaded.scene.objects[0].translation_m, [4., 5., 1.5]);
    assert!(loaded.scene.objects[0].webots_node().contains("mass 12"));
    draft.objects[0].id = draft.robots[0].id.clone();
    assert!(o.validate_scene("debug", draft).is_err());
}

#[test]
fn ground_friction_round_trips_and_rejects_invalid_values() {
    let f = Fixture::new(json!([{"id":"controller","command":["/usr/bin/true"]}]), 1);
    let o = service(&f);
    let initial = o.scene_document("debug").unwrap();
    let mut draft = initial.document;
    draft.ground_friction = Some(3.5);
    draft.ground_rolling_resistance = Some(0.012);
    o.save_scene(
        "debug",
        Save {
            revision: Some(initial.revision),
            document: draft.clone(),
        },
    )
    .unwrap();
    let reopened = service(&f);
    let saved = reopened.scene_document("debug").unwrap().document;
    assert_eq!(saved.ground_friction, Some(3.5));
    assert_eq!(saved.ground_rolling_resistance, Some(0.012));
    let store = arena_runtime::project::ProjectStore::new(
        &arena_config::load(f.root.join("platform.json")).unwrap(),
        &f.root.join("state"),
    )
    .unwrap();
    assert_eq!(
        store
            .validate("debug", &saved)
            .unwrap()
            .scene
            .ground_friction,
        Some(3.5)
    );
    assert_eq!(
        store
            .validate("debug", &saved)
            .unwrap()
            .scene
            .ground_rolling_resistance,
        Some(0.012)
    );
    draft.ground_friction = Some(-1.);
    assert!(o.validate_scene("debug", draft).is_err());
    let mut invalid = saved;
    invalid.ground_rolling_resistance = Some(1.1);
    assert!(o.validate_scene("debug", invalid).is_err());
}

#[test]
fn transforms_round_trip_and_identity_keeps_the_legacy_revision() {
    let f = Fixture::new(json!([{"id":"controller","command":["/usr/bin/true"]}]), 1);
    let o = service(&f);
    let initial = o.scene_document("debug").unwrap();
    let mut raw = serde_json::to_value(&initial.document).unwrap();
    let original = raw.clone();
    raw["robots"][0]["roll_rad"] = json!(0);
    raw["robots"][0]["pitch_rad"] = json!(-0.);
    raw["robots"][0]["scale"] = json!([1, 1, 1]);
    let identity = o
        .save_scene(
            "debug",
            Save {
                revision: Some(initial.revision.clone()),
                document: serde_json::from_value(raw.clone()).unwrap(),
            },
        )
        .unwrap();
    assert_eq!(identity.revision, initial.revision);
    assert_eq!(serde_json::to_value(identity.document).unwrap(), original);

    raw["robots"][0]["roll_rad"] = json!(-0.25);
    raw["robots"][0]["pitch_rad"] = json!(0.5);
    raw["robots"][0]["scale"] = json!([1.5, 1.5, 1.5]);
    raw["objects"] = json!([{
        "id":"crate","geometry":{"kind":"box","size_m":[1.,2.,3.]},
        "translation_m":[4.,5.,1.5],"yaw_rad":0.25,"roll_rad":0.1,
        "pitch_rad":0.3,"scale":[0.5,2.,4.],"color":"#806040","mass_kg":12.
    }]);
    let saved = o
        .save_scene(
            "debug",
            Save {
                revision: Some(identity.revision),
                document: serde_json::from_value(raw.clone()).unwrap(),
            },
        )
        .unwrap();
    assert_ne!(saved.revision, initial.revision);
    let reopened = service(&f).scene_document("debug").unwrap();
    assert_eq!(reopened.revision, saved.revision);
    assert_eq!(serde_json::to_value(&reopened.document).unwrap(), raw);
    let store = arena_runtime::project::ProjectStore::new(
        &arena_config::load(f.root.join("platform.json")).unwrap(),
        &f.root.join("state"),
    )
    .unwrap();
    let loaded = store.validate("debug", &reopened.document).unwrap();
    assert_eq!(loaded.robots[0].instance.scale, [1.5; 3]);
    assert_eq!(loaded.robots[0].instance.roll_rad, -0.25);
    assert_eq!(loaded.robots[0].instance.pitch_rad, 0.5);
    assert_eq!(loaded.scene.objects[0].scale, [0.5, 2., 4.]);

    for scale in [[1., 1., 2.], [0.; 3], [101.; 3]] {
        let mut invalid = reopened.document.clone();
        invalid.robots[0].scale = scale;
        assert!(o.validate_scene("debug", invalid).is_err());
    }
    raw["robots"][0]["scale"] = json!([1, 1]);
    assert!(serde_json::from_value::<arena_runtime::project::Document>(raw).is_err());
}

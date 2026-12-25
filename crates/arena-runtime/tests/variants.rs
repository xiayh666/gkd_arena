mod support;
use arena_runtime::{Operations, variants};
use serde_json::json;
use std::{collections::BTreeMap, path::PathBuf};
use support::Fixture;
fn fingerprint(bytes: &[u8]) -> String {
    format!(
        "{:016x}",
        bytes
            .iter()
            .fold(14695981039346656037u64, |h, b| (h ^ u64::from(*b))
                .wrapping_mul(1099511628211))
    )
}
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
// 双机可选不同变体，历史场景固定旧快照；冲突/非法型号不能覆盖配置，源PROTO不变。
#[test]
fn variants_pin_proto_preview_and_hardware_together() {
    let f = Fixture::new(json!([{"id":"observer","command":["/usr/bin/true"]}]), 2);
    let mut robot: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    robot["hardware"] = json!({"devices":{"schema_version":1,"joints":["wheel"],"motors":[{"name":"drive","model":"DJI_M3508","bus":"can0","id":1,"joint":"wheel"}],"command_timeout_ms":100,"sample_timeout_ms":100},"imus":[],"remotes":[]});
    f.write("robot.json", robot);
    let mut platform: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("platform.json")).unwrap()).unwrap();
    platform["webots"] = json!({"executable":"/usr/bin/true","controller":"/usr/bin/true"});
    f.write("platform.json", platform);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("scene.json")).unwrap()).unwrap();
    scene["world"] = json!("World.wbt");
    f.write("scene.json", scene);
    let world_text = "#VRML_SIM R2025a utf8\nWorldInfo {}\n";
    std::fs::write(f.root.join("World.wbt"), world_text).unwrap();
    std::fs::write(f.root.join("field.stl"), b"field").unwrap();
    let world_asset = format!("variant-test-{}.stl", arena_robot_runtime::generation());
    let world_dist =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/dist/assets/worlds");
    std::fs::create_dir_all(&world_dist).unwrap();
    std::fs::write(world_dist.join(&world_asset), b"field").unwrap();
    f.write("World.preview.json",json!({"world_text":world_text,"mesh":"field.stl","mesh_fingerprint":fingerprint(b"field"),"url":format!("/assets/worlds/{world_asset}")}));

    let source = "#VRML_SIM R2025a utf8\nPROTO Fixture [] { Robot { children [ DEF BODY Shape { appearance PBRAppearance { baseColor 0.1 0.2 0.3 } geometry Box { size 1 1 1 } } ] } }";
    std::fs::write(f.root.join("Fixture.proto"), source).unwrap();
    let asset = format!("fixture-{}.glb", arena_robot_runtime::generation());
    let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/dist/assets/robots");
    std::fs::create_dir_all(&dist).unwrap();
    let gltf = json!({"asset":{"version":"2.0"},"nodes":[{"name":"chassis","children":[1]},{"name":"BODY","mesh":0}],"materials":[{"name":"BODY","pbrMetallicRoughness":{"baseColorFactor":[0.1,0.2,0.3,1.]}}]});
    let mut js = serde_json::to_vec(&gltf).unwrap();
    while !js.len().is_multiple_of(4) {
        js.push(b' ');
    }
    let mut bytes = b"glTF".to_vec();
    bytes.extend(2u32.to_le_bytes());
    bytes.extend((20 + js.len() + 8).to_le_bytes()[..4].iter());
    bytes.extend((js.len() as u32).to_le_bytes());
    bytes.extend(0x4e4f534au32.to_le_bytes());
    bytes.extend(js);
    bytes.extend(0u32.to_le_bytes());
    bytes.extend(0x004e4942u32.to_le_bytes());
    std::fs::write(dist.join(&asset), &bytes).unwrap();
    for ext in ["-edges.json", "-edges.bin"] {
        std::fs::write(
            dist.join(asset.replace(".glb", ext)),
            if ext.ends_with("json") {
                b"{}" as &[u8]
            } else {
                b""
            },
        )
        .unwrap();
    }
    f.write("Fixture.editor.json",json!({"prototype_fingerprint":fingerprint(source.as_bytes()),"mesh_fingerprints":{},"glb_fingerprint":fingerprint(&bytes),"model_revision":"base","visual":{"url":format!("/assets/robots/{asset}"),"model_revision":"base","nodes":["chassis"],"source_kind":"webots_proto"}}));
    let o = service(&f);
    let default = o.variants("fixture:unversioned").unwrap().remove(0);
    let mut spec = default.spec;
    spec.name = "Red motor".into();
    spec.colors.insert("chassis".into(), "#ff0000".into());
    spec.motors.insert("drive".into(), "DJI_M2006".into());
    spec.parts.insert("motor:drive".into(), vec!["BODY".into()]);
    spec.entries.insert(
        "component:mount".into(),
        variants::Entry {
            name: "Mount".into(),
            kind: variants::EntryKind::Component,
            component_type: variants::ComponentType::Custom,
            motor: None,
            model: String::new(),
            camera: None,
            lidar: None,
            video: None,
            description: String::new(),
        },
    );
    spec.entries.insert(
        "appearance:trim".into(),
        variants::Entry {
            name: "Trim".into(),
            kind: variants::EntryKind::Appearance,
            component_type: variants::ComponentType::Custom,
            motor: None,
            model: String::new(),
            camera: None,
            lidar: None,
            video: None,
            description: String::new(),
        },
    );
    spec.parts
        .insert("component:mount".into(), vec!["BODY".into()]);
    spec.parts
        .insert("appearance:trim".into(), vec!["BODY".into()]);

    spec.entries
        .get_mut("component:mount")
        .unwrap()
        .component_type = variants::ComponentType::Motor;
    spec.entries.get_mut("component:mount").unwrap().motor = Some(
        serde_json::from_value(
            json!({"name":"extra","model":"DJI_M2006","bus":"can1","id":2,"joint":"wheel"}),
        )
        .unwrap(),
    );
    let mut invalid_motor = spec.clone();
    invalid_motor
        .entries
        .get_mut("component:mount")
        .unwrap()
        .motor
        .as_mut()
        .unwrap()
        .id = 1;
    invalid_motor
        .entries
        .get_mut("component:mount")
        .unwrap()
        .motor
        .as_mut()
        .unwrap()
        .bus = "can0".into();
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-motor",
            variants::Save {
                revision: None,
                spec: invalid_motor
            }
        )
        .is_err()
    );
    spec.mesh_colors.insert("BODY".into(), "#ff0000".into());
    let mut invalid_parts = spec.clone();
    invalid_parts
        .parts
        .insert("motor:drive".into(), vec!["missing-part".into()]);
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "red",
            variants::Save {
                revision: None,
                spec: invalid_parts
            }
        )
        .is_err()
    );
    for (id, entry) in [
        (
            "component:camera",
            json!({"name":"Camera", "kind":"component", "component_type":"camera", "camera":{"width":1920,"height":1080,"fps":60,"fov_deg":100}}),
        ),
        (
            "component:video",
            json!({"name":"Video", "kind":"component", "component_type":"video", "video":{"codec":"h265","bitrate_mbps":12}}),
        ),
    ] {
        spec.entries
            .insert(id.into(), serde_json::from_value(entry).unwrap());
    }
    let mut invalid_camera = spec.clone();
    invalid_camera
        .entries
        .get_mut("component:camera")
        .unwrap()
        .camera
        .as_mut()
        .unwrap()
        .fov_deg = 180.;
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-camera",
            variants::Save {
                revision: None,
                spec: invalid_camera
            }
        )
        .is_err()
    );
    let mut invalid_video = spec.clone();
    invalid_video
        .entries
        .get_mut("component:video")
        .unwrap()
        .video
        .as_mut()
        .unwrap()
        .codec = "unknown".into();
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-video",
            variants::Save {
                revision: None,
                spec: invalid_video
            }
        )
        .is_err()
    );
    let first = o
        .save_variant(
            "fixture:unversioned",
            "red",
            variants::Save {
                revision: None,
                spec: spec.clone(),
            },
        )
        .unwrap();
    let saved = o.variants("fixture:unversioned").unwrap();
    assert_eq!(
        saved[1].spec.entries["component:camera"]
            .camera
            .as_ref()
            .unwrap()
            .width,
        1920
    );
    assert_eq!(
        saved[1].spec.entries["component:video"]
            .video
            .as_ref()
            .unwrap()
            .codec,
        "h265"
    );
    // 复用同一基础PROTO的其他机器人版本不能继承本版本的变体。
    let mut another_version = arena_config::load(f.root.join("platform.json"))
        .unwrap()
        .robots[0]
        .source_definition
        .clone();
    another_version.version = Some("1.0.0".into());
    assert_eq!(
        variants::list(&f.root.join("Fixture.proto"), &another_version)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        o.variants("fixture:unversioned").unwrap()[1].spec.parts["motor:drive"],
        vec!["BODY"]
    );
    assert_eq!(
        o.variants("fixture:unversioned").unwrap()[1]
            .spec
            .entries
            .len(),
        4
    );
    {
        // A PROTO owns its navigation launch and dependency closure; version-wide edits cannot overwrite it.
        let version_programs = o.programs("fixture:unversioned").unwrap();
        let mut pinned_spec = o.variants("fixture:unversioned").unwrap()[0].spec.clone();
        let mut programs = version_programs.programs.clone();
        let mut navigation = programs[0].clone();
        navigation.id = "navigation".into();
        navigation.command = Some(vec!["/usr/bin/sleep".into(), "30".into()]);
        navigation.depends_on = vec![programs[0].id.clone()];
        programs.push(navigation);
        pinned_spec.name = "sentry".into();
        pinned_spec.programs = Some(programs);
        let pinned = o
            .save_variant(
                "fixture:unversioned",
                "sentry",
                variants::Save {
                    revision: None,
                    spec: pinned_spec,
                },
            )
            .unwrap();
        assert_eq!(
            o.programs("fixture:unversioned").unwrap().revision,
            version_programs.revision
        );
        let workspace = o.workspace().unwrap();
        let template = workspace
            .templates
            .iter()
            .find(|t| t.variant_id == "sentry")
            .unwrap();
        assert!(template.programs.contains(&"navigation".into()));
        let store = arena_runtime::project::ProjectStore::new(
            &arena_config::load(f.root.join("platform.json")).unwrap(),
            &f.root.join("state"),
        )
        .unwrap();
        let mut document = store.document(&workspace.scenes[0].key).unwrap().document;
        document.robots[0].template = template.key.clone();
        document.robots[0].model_revision = Some(pinned.revision);
        document.robots[0].programs = Some(vec!["navigation".into()]);
        let loaded = store.validate(&workspace.scenes[0].key, &document).unwrap();
        assert!(loaded.robots[0].programs_pinned);
        assert_eq!(loaded.robots[0].definition.programs.len(), 2);
        let prepared = store.apply_programs(&loaded).unwrap();
        assert_eq!(prepared.robots[0].definition.programs.len(), 2);
        assert!(
            prepared.robots[0]
                .definition
                .programs
                .iter()
                .any(|p| p.id == "navigation")
        );
        assert!(
            !prepared.robots[1]
                .definition
                .programs
                .iter()
                .any(|p| p.id == "navigation")
        );
        let current = o.variant_programs("fixture:unversioned", "sentry").unwrap();
        let saved = o
            .save_variant_programs(
                "fixture:unversioned",
                "sentry",
                arena_runtime::programs::Save {
                    revision: current.revision,
                    programs: current.programs,
                },
            )
            .unwrap();
        assert_eq!(saved.programs.len(), 2);
        o.delete_variant(
            "fixture:unversioned",
            "sentry",
            variants::Delete {
                revision: saved.revision,
            },
        )
        .unwrap();
    }
    let workspace = o.workspace().unwrap();
    let template = workspace
        .templates
        .iter()
        .find(|t| t.variant_id == "red")
        .unwrap();
    let mut scene = o.scene_document("debug").unwrap();
    scene.document.robots[0].template = template.key.clone();
    scene.document.robots[0].model_revision = Some(first.revision.clone());
    let store = arena_runtime::project::ProjectStore::new(
        &arena_config::load(f.root.join("platform.json")).unwrap(),
        &f.root.join("state"),
    )
    .unwrap();
    let loaded = store.validate("debug", &scene.document).unwrap();
    assert_eq!(
        loaded.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .model,
        "DJI_M2006"
    );
    assert_eq!(
        loaded.robots[1]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .model,
        "DJI_M3508"
    );
    assert_eq!(
        loaded.robots[0]
            .prototype
            .file_name()
            .unwrap()
            .to_str()
            .unwrap(),
        first.prototype
    );
    assert!(
        std::fs::read_to_string(&loaded.robots[0].prototype)
            .unwrap()
            .contains("baseColor 1 0 0")
    );
    assert_eq!(
        loaded.robots[0]
            .source_definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .model,
        "DJI_M2006"
    );
    assert!(
        loaded.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors
            .iter()
            .any(|m| m.name == "extra" && m.model == "DJI_M2006")
    );
    assert!(
        !loaded.robots[1]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors
            .iter()
            .any(|m| m.name == "extra")
    );
    let prepared = store.apply_programs(&loaded).unwrap();
    assert!(
        prepared.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors
            .iter()
            .any(|m| m.name == "extra")
    );
    assert_eq!(
        prepared.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .model,
        "DJI_M2006"
    );
    spec.colors.insert("chassis".into(), "#0000ff".into());
    let second = o
        .save_variant(
            "fixture:unversioned",
            "red",
            variants::Save {
                revision: Some(first.revision.clone()),
                spec: spec.clone(),
            },
        )
        .unwrap();
    assert_ne!(first.revision, second.revision);
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "red",
            variants::Save {
                revision: Some(first.revision.clone()),
                spec: spec.clone()
            }
        )
        .unwrap_err()
        .to_string()
        .contains("conflict")
    );
    spec.motors = BTreeMap::from([("drive".into(), "not-a-real-model".into())]);
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "red",
            variants::Save {
                revision: Some(second.revision.clone()),
                spec
            }
        )
        .is_err()
    );
    assert_eq!(
        service(&f)
            .variants("fixture:unversioned")
            .unwrap()
            .into_iter()
            .find(|v| v.id == "red")
            .unwrap()
            .revision,
        second.revision
    );
    let old = store.validate("debug", &scene.document).unwrap();
    assert_eq!(old.robots[0].prototype, loaded.robots[0].prototype);
    assert_eq!(
        std::fs::read_to_string(f.root.join("Fixture.proto")).unwrap(),
        source
    );
    assert_eq!(
        o.variants("fixture:unversioned").unwrap()[0].spec.motors["drive"],
        "DJI_M3508"
    );
    // 删除从管理目录移除，但历史场景仍能加载原快照；过期删除与基础PROTO删除均拒绝。
    assert!(
        o.delete_variant(
            "fixture:unversioned",
            "red",
            variants::Delete {
                revision: first.revision.clone()
            }
        )
        .unwrap_err()
        .to_string()
        .contains("conflict")
    );
    assert!(
        o.delete_variant(
            "fixture:unversioned",
            "default",
            variants::Delete {
                revision: "base".into()
            }
        )
        .is_err()
    );
    o.delete_variant(
        "fixture:unversioned",
        "red",
        variants::Delete {
            revision: second.revision.clone(),
        },
    )
    .unwrap();
    assert_eq!(
        service(&f).variants("fixture:unversioned").unwrap().len(),
        1
    );
    assert!(
        o.workspace()
            .unwrap()
            .templates
            .iter()
            .filter(|t| t.variant_id == "red")
            .all(|t| !t.is_current)
    );
    assert_eq!(
        store.validate("debug", &scene.document).unwrap().robots[0].prototype,
        loaded.robots[0].prototype
    );
    let mut named_spec = first.spec.clone();
    named_spec
        .component_names
        .insert("motor:drive".into(), "主驱动".into());
    let named = o
        .save_variant(
            "fixture:unversioned",
            "named",
            variants::Save {
                revision: None,
                spec: named_spec.clone(),
            },
        )
        .unwrap();
    assert_eq!(
        o.variants("fixture:unversioned")
            .unwrap()
            .iter()
            .find(|v| v.id == named.id)
            .unwrap()
            .spec
            .component_names["motor:drive"],
        "主驱动"
    );
    named_spec
        .component_names
        .insert("motor:missing".into(), "错误".into());
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-name",
            variants::Save {
                revision: None,
                spec: named_spec
            }
        )
        .is_err()
    );
    // 删除基础电机仅影响当前PROTO；可释放CAN地址供新电机使用。
    let mut removed_spec = first.spec.clone();
    removed_spec.removed_components = vec!["motor:drive".into()];
    removed_spec.parts.remove("motor:drive");
    let extra = removed_spec
        .entries
        .get_mut("component:mount")
        .unwrap()
        .motor
        .as_mut()
        .unwrap();
    extra.bus = "can0".into();
    extra.id = 1;
    let removed = o
        .save_variant(
            "fixture:unversioned",
            "removed",
            variants::Save {
                revision: None,
                spec: removed_spec.clone(),
            },
        )
        .unwrap();
    let mut without_drive = loaded.clone();
    variants::apply(
        &mut without_drive.robots[1],
        &f.root.join("Fixture.proto"),
        &removed,
    )
    .unwrap();
    for definition in [
        &without_drive.robots[1].definition,
        &without_drive.robots[1].source_definition,
    ] {
        let motors = &definition.hardware.as_ref().unwrap().devices.motors;
        assert_eq!(motors.len(), 1);
        assert_eq!(motors[0].name, "extra");
    }
    let prepared_removed = store.apply_programs(&without_drive).unwrap();
    assert_eq!(
        prepared_removed.robots[1]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .name,
        "extra"
    );
    assert_eq!(
        loaded.robots[1]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .name,
        "drive"
    );
    // 无电机配置仍可保存；非法删除键和残留关联被拒绝。
    removed_spec.entries.remove("component:mount");
    removed_spec.parts.remove("component:mount");
    let empty = o
        .save_variant(
            "fixture:unversioned",
            "no-motors",
            variants::Save {
                revision: None,
                spec: removed_spec.clone(),
            },
        )
        .unwrap();
    let mut empty_robot = loaded.robots[1].clone();
    variants::apply(&mut empty_robot, &f.root.join("Fixture.proto"), &empty).unwrap();
    assert!(
        empty_robot
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors
            .is_empty()
    );
    for removed in [
        vec!["motor:missing".into()],
        vec!["motor:drive".into(), "motor:drive".into()],
        vec!["can:can0".into()],
    ] {
        let mut bad = removed_spec.clone();
        bad.removed_components = removed;
        assert!(
            o.save_variant(
                "fixture:unversioned",
                "bad-remove",
                variants::Save {
                    revision: None,
                    spec: bad
                }
            )
            .is_err()
        );
    }
    removed_spec
        .parts
        .insert("motor:drive".into(), vec!["BODY".into()]);
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-associations",
            variants::Save {
                revision: None,
                spec: removed_spec
            }
        )
        .is_err()
    );
    // 接口快照真实更改端点及程序绑定；历史实例、全局程序覆盖和基础定义保持隔离。
    let mut interface_spec = o.variants("fixture:unversioned").unwrap()[0].spec.clone();
    interface_spec.name = "Interface fixture".into();
    let mut rebound = arena_config::load(f.root.join("platform.json")).unwrap();
    let mut config =
        arena_config::InterfaceConfiguration::from_robot(&rebound.robots[0].source_definition);
    config.can[0].name = "drive_bus".into();
    config.components.insert(
        "motor:drive".into(),
        arena_config::Connection {
            interface: "drive_bus".into(),
            address: Some(2),
        },
    );
    config.network.push(arena_config::NetworkEndpoint {
        name: "vision".into(),
        protocol: "udp".into(),
        address: "127.0.0.1".into(),
        port: 9000,
    });
    config
        .programs
        .insert("observer".into(), vec!["drive_bus".into(), "vision".into()]);
    interface_spec.entries.insert(
        "component:camera".into(),
        serde_json::from_value(
            json!({"name":"Camera","kind":"component","component_type":"camera","model":"Fixture"}),
        )
        .unwrap(),
    );
    config.components.insert(
        "component:camera".into(),
        arena_config::Connection {
            interface: "vision".into(),
            address: None,
        },
    );
    interface_spec.interfaces = Some(config);
    let configured = o
        .save_variant(
            "fixture:unversioned",
            "interfaces",
            variants::Save {
                revision: None,
                spec: interface_spec.clone(),
            },
        )
        .unwrap();
    variants::apply(
        &mut rebound.robots[0],
        &f.root.join("Fixture.proto"),
        &configured,
    )
    .unwrap();
    assert_eq!(rebound.robots[0].definition.can_buses[0], "drive_bus");
    assert_eq!(
        rebound.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .id,
        2
    );
    let prepared = store.apply_programs(&rebound).unwrap();
    assert!(
        prepared.robots[0]
            .definition
            .programs
            .iter()
            .find(|p| p.id == "observer")
            .unwrap()
            .interfaces
            .contains(&"vision".into())
    );
    assert_eq!(loaded.robots[0].definition.can_buses[0], "can0");
    // 自定义型号参数随PROTO冻结，修改/删除型号库条目不会改变已有快照。
    let mut model = arena_devices::builtin_models()
        .into_iter()
        .find(|m| m.name == "DJI_M3508")
        .unwrap();
    model.name = "Fixture_Custom".into();
    model.reduction = 42.;
    let model_entry = o
        .save_device_model(
            &model.name,
            arena_runtime::device_models::Save {
                revision: None,
                definition: model.clone(),
            },
        )
        .unwrap();
    let mut frozen_spec = configured.spec.clone();
    frozen_spec.device_models = vec![model.clone()];
    frozen_spec
        .motors
        .insert("drive".into(), model.name.clone());
    let frozen = o
        .save_variant(
            "fixture:unversioned",
            "model-snapshot",
            variants::Save {
                revision: None,
                spec: frozen_spec,
            },
        )
        .unwrap();
    model.reduction = 84.;
    let updated = o
        .save_device_model(
            &model.name,
            arena_runtime::device_models::Save {
                revision: Some(model_entry.revision),
                definition: model.clone(),
            },
        )
        .unwrap();
    o.delete_device_model(
        &model.name,
        arena_runtime::device_models::Delete {
            revision: updated.revision,
        },
    )
    .unwrap();
    let mut frozen_robot = arena_config::load(f.root.join("platform.json"))
        .unwrap()
        .robots
        .remove(0);
    variants::apply(&mut frozen_robot, &f.root.join("Fixture.proto"), &frozen).unwrap();
    assert_eq!(
        frozen_robot
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .registry()
            .unwrap()
            .model(&model.name)
            .unwrap()
            .reduction,
        42.
    );
    let mut unknown_binding = interface_spec.clone();
    unknown_binding
        .interfaces
        .as_mut()
        .unwrap()
        .components
        .insert(
            "component:missing".into(),
            arena_config::Connection {
                interface: "vision".into(),
                address: None,
            },
        );
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "unknown-binding",
            variants::Save {
                revision: None,
                spec: unknown_binding
            }
        )
        .is_err()
    );
    // Enabled capture must publish an actual Camera and hardware snapshot; metadata stays opt-in.
    let mut capture = interface_spec.clone();
    capture.interfaces.as_mut().unwrap().network[0].protocol = "tcp".into();
    capture.entries.get_mut("component:camera").unwrap().camera = Some(serde_json::from_value(json!({"enabled":true,"width":320,"height":240,"fps":15,"fov_deg":80,"mount":{"parent":"","translation_m":[0.2,0,0.3],"rotation":[0,0,1,0]}})).unwrap());
    let camera_variant = o
        .save_variant(
            "fixture:unversioned",
            "capture",
            variants::Save {
                revision: None,
                spec: capture.clone(),
            },
        )
        .unwrap();
    let camera_proto = std::fs::read_to_string(f.root.join(&camera_variant.prototype)).unwrap();
    assert!(camera_proto.contains("Camera { name \"arena_camera_camera\""));
    assert!(camera_proto.contains("width 320 height 240"));
    let mut camera_robot = rebound.robots[0].clone();
    variants::apply(
        &mut camera_robot,
        &f.root.join("Fixture.proto"),
        &camera_variant,
    )
    .unwrap();
    let hw = camera_robot.definition.hardware.as_ref().unwrap();
    assert_eq!(hw.cameras.len(), 1);
    assert_eq!(hw.cameras[0].port, 9000);
    assert_eq!(hw.cameras[0].device, "arena_camera_camera");
    assert!(
        rebound.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .cameras
            .is_empty()
    );
    capture.interfaces.as_mut().unwrap().network[0].protocol = "udp".into();
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-capture",
            variants::Save {
                revision: None,
                spec: capture.clone()
            }
        )
        .is_err()
    );
    capture.interfaces.as_mut().unwrap().network[0].protocol = "tcp".into();
    capture
        .entries
        .get_mut("component:camera")
        .unwrap()
        .camera
        .as_mut()
        .unwrap()
        .width = 4096;
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "oversize-capture",
            variants::Save {
                revision: None,
                spec: capture
            }
        )
        .is_err()
    );
    interface_spec.interfaces.as_mut().unwrap().can.clear();
    assert!(
        o.save_variant(
            "fixture:unversioned",
            "bad-interfaces",
            variants::Save {
                revision: None,
                spec: interface_spec
            }
        )
        .is_err()
    );
    let _ = std::fs::remove_file(world_dist.join(world_asset));
    // Remove only assets created by this test, including their dev copies.
    for name in [
        asset.clone(),
        first.visual.unwrap()["url"]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap()
            .to_owned(),
        second.visual.unwrap()["url"]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap()
            .to_owned(),
    ] {
        for root in [
            dist.clone(),
            dist.parent()
                .unwrap()
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join("public/assets/robots"),
        ] {
            for suffix in [".glb", "-edges.bin", "-edges.json"] {
                let _ = std::fs::remove_file(root.join(name.replace(".glb", suffix)));
            }
        }
    }
}

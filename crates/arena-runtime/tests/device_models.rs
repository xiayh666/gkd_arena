mod support;
use arena_runtime::{Operations, device_models};
use serde_json::json;
use std::path::PathBuf;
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
// 自定义型号原子保存且重启可读；内置不可覆盖，冲突与协议参数错误不覆盖有效配置。
#[test]
fn model_library_is_persistent_and_revision_checked() {
    let f = Fixture::new(json!([{"id":"observe","command":["/bin/true"]}]), 1);
    let o = service(&f);
    let builtins = o.device_models().unwrap();
    assert!(builtins.models.iter().all(|m| m.read_only));
    let mut model = builtins.models[0].definition.clone();
    let original = model.name.clone();
    model.name = "Custom_Drive".into();
    let saved = o
        .save_device_model(
            &model.name,
            device_models::Save {
                revision: None,
                definition: model.clone(),
            },
        )
        .unwrap();
    assert!(!saved.read_only);
    assert!(
        o.save_device_model(
            &model.name,
            device_models::Save {
                revision: None,
                definition: model.clone()
            }
        )
        .is_err()
    );
    let mut invalid = model.clone();
    invalid.protocol = "unknown".into();
    assert!(
        o.save_device_model(
            &model.name,
            device_models::Save {
                revision: Some(saved.revision.clone()),
                definition: invalid
            }
        )
        .is_err()
    );
    assert!(
        o.save_device_model(
            &original,
            device_models::Save {
                revision: None,
                definition: builtins.models[0].definition.clone()
            }
        )
        .is_err()
    );
    assert!(
        o.delete_device_model(
            &model.name,
            device_models::Delete {
                revision: "stale".into()
            }
        )
        .is_err()
    );
    drop(o);
    let o = service(&f);
    assert!(
        o.catalog()
            .unwrap()
            .device_models
            .iter()
            .any(|m| m.name == model.name && !m.read_only)
    );
    o.delete_device_model(
        &model.name,
        device_models::Delete {
            revision: saved.revision,
        },
    )
    .unwrap();
    assert!(
        !o.device_models()
            .unwrap()
            .models
            .iter()
            .any(|m| m.definition.name == model.name)
    );
}
// 型号协议参数必须能实际构建设备驱动，不接受只有外壳正确的未知字段或非法比例。
#[test]
fn invalid_model_capabilities_are_rejected() {
    let mut model = arena_devices::builtin_models()[0].clone();
    model.name = "bad".into();
    model.command_limit = 0.;
    assert!(device_models::validate(&model).is_err());
    model.command_limit = 100.;
    model.parameters = json!({"command_ids":"wrong"});
    assert!(device_models::validate(&model).is_err());
}

// 真实HTTP合同包含只读来源、创建冲突和删除revision检查，不提供控制进程或秘密参数。
#[tokio::test]
async fn model_library_http_contract() {
    let f = Fixture::new(json!([{"id":"observe","command":["/bin/true"]}]), 1);
    let o = service(&f);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, arena_runtime::router(o))
            .await
            .unwrap();
    });
    let client = reqwest::Client::new();
    let root = format!("http://{address}/api/v1/device-models");
    let doc: serde_json::Value = client
        .get(&root)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(doc["models"][0]["read_only"], true);
    let mut definition = doc["models"][0]["definition"].clone();
    definition["name"] = json!("Http_Custom");
    let url = format!("{root}/Http_Custom");
    let body = json!({"revision":null,"definition":definition});
    let saved = client.put(&url).json(&body).send().await.unwrap();
    assert!(saved.status().is_success());
    let saved: serde_json::Value = saved.json().await.unwrap();
    assert_eq!(
        client.put(&url).json(&body).send().await.unwrap().status(),
        reqwest::StatusCode::CONFLICT
    );
    assert_eq!(
        client
            .delete(&url)
            .json(&json!({"revision":"stale"}))
            .send()
            .await
            .unwrap()
            .status(),
        reqwest::StatusCode::CONFLICT
    );
    assert!(
        client
            .delete(&url)
            .json(&json!({"revision":saved["revision"]}))
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    server.abort();
}

// 每个内置型号都可作为自定义型号模板，A0型号不应误要求具体电机实例的速度标定。
#[test]
fn every_builtin_profile_can_be_copied_and_schema_matches_codec() {
    let schemas = arena_devices::profiles::protocol_schemas();
    for mut model in arena_devices::builtin_models() {
        model.name = format!("Copy_{}", model.name);
        assert!(
            schemas
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == model.protocol)
        );
        device_models::validate(&model).unwrap();
    }
    let mut invalid = arena_devices::builtin_models()
        .into_iter()
        .find(|m| m.protocol == "a0_current")
        .unwrap();
    invalid.name = "Invalid_A0".into();
    invalid.parameters["address_base"] = json!(2047);
    assert!(device_models::validate(&invalid).is_err());
}

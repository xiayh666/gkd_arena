mod support;
use arena_runtime::{Command, Operations, programs::Save};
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
// 源入口/环境不回显；公开覆盖原子持久化，冲突与错误依赖不会覆盖有效配置。
#[test]
fn public_program_overrides_preserve_private_source_configuration() {
    let f = Fixture::new(
        json!([{"id":"control","command":["/usr/bin/sleep","60"],"environment":{"PRIVATE_VALUE":"fixture-private"}}]),
        1,
    );
    let o = service(&f);
    let doc = o.programs("fixture:unversioned").unwrap();
    let public = serde_json::to_string(&doc).unwrap();
    assert!(!public.contains("fixture-private"));
    assert!(!public.contains("/usr/bin/sleep"));
    assert!(doc.programs[0].command.is_none());
    let mut specs = doc.programs.clone();
    specs[0].purpose = arena_config::ProgramPurpose::Control;
    let saved = o
        .save_programs(
            "fixture:unversioned",
            Save {
                revision: doc.revision.clone(),
                programs: specs.clone(),
            },
        )
        .unwrap();
    assert!(
        o.save_programs(
            "fixture:unversioned",
            Save {
                revision: doc.revision,
                programs: specs
            }
        )
        .unwrap_err()
        .to_string()
        .contains("conflict")
    );
    let mut invalid = saved.programs.clone();
    invalid[0].depends_on = vec!["missing".into()];
    assert!(
        o.save_programs(
            "fixture:unversioned",
            Save {
                revision: saved.revision.clone(),
                programs: invalid
            }
        )
        .is_err()
    );
    assert_eq!(
        service(&f)
            .programs("fixture:unversioned")
            .unwrap()
            .revision,
        saved.revision
    );
}
// 保存不启动程序，下一次场景启动应用覆盖，已有程序私有环境保持且场景草稿不被偷偷载入。
#[tokio::test]
async fn scene_start_applies_programs_without_loading_unsaved_scene() {
    let f = Fixture::new(
        json!([{"id":"control","command":["/usr/bin/sh","-c","test \"$PRIVATE_VALUE\" = fixture-private && touch /work/source.ready; sleep 60"],"ready_file":"/work/source.ready","environment":{"PRIVATE_VALUE":"fixture-private"}}]),
        2,
    );
    // First-only instance values must not leak into the second robot via a shared definition.
    f.write("scene.json",json!({"config_version":1,"id":"debug","robots":[
        {"id":"robot-0","definition":"robot.json","program_environment":{"control":{"FIRST_ONLY":"first"}}},
        {"id":"robot-1","definition":"robot.json"}
    ]}));
    let mut robot: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    robot["programs"][0]["command"] = json!([
        "/usr/bin/sh",
        "-c",
        "if [ \"$ARENA_ROBOT_ID\" = robot-1 ]; then test -z \"$FIRST_ONLY\" || exit 1; fi; test \"$PRIVATE_VALUE\" = fixture-private && touch /work/source.ready; sleep 60"
    ]);
    f.write("robot.json", robot);
    let o = service(&f);
    let doc = o.programs("fixture:unversioned").unwrap();
    let mut programs = doc.programs;
    programs.push(serde_json::from_value(json!({"id":"vision","purpose":"vision","execution":{"kind":"native"},"command":["/usr/bin/sh","-c","test -f /work/source.ready && touch /work/vision.ready; sleep 60"],"depends_on":["control"],"ready_file":"/work/vision.ready","startup_timeout_ms":3000})).unwrap());
    o.save_programs(
        "fixture:unversioned",
        Save {
            revision: doc.revision,
            programs,
        },
    )
    .unwrap();
    assert_eq!(o.status().scene.robots[0].programs.len(), 1);
    let scene = o.scene_document("debug").unwrap();
    let mut changed = scene.document;
    changed.robots.pop();
    o.save_scene(
        "debug",
        arena_runtime::project::Save {
            revision: Some(scene.revision),
            document: changed,
        },
    )
    .unwrap();
    complete(&o, Command::Start).await;
    let status = o.status();
    assert_eq!(status.scene.robots.len(), 2);
    assert!(
        status
            .scene
            .robots
            .iter()
            .all(|r| r.programs.len() == 2 && r.programs_running)
    );
    complete(&o, Command::Stop).await;
}
// HTTP契约拒绝非法内容，且不公开原配置环境字段。
#[tokio::test]
async fn program_http_contract() {
    let f = Fixture::new(
        json!([{"id":"control","command":["/usr/bin/sleep","60"],"environment":{"SECRET":"fixture-secret"}}]),
        1,
    );
    let o = service(&f);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, arena_runtime::router(o))
            .await
            .unwrap();
    });
    let client = reqwest::Client::new();
    let url = format!("http://{address}/api/v1/definitions/fixture:unversioned/programs");
    let response = client.get(&url).send().await.unwrap().text().await.unwrap();
    assert!(!response.contains("fixture-secret"));
    let doc: serde_json::Value = serde_json::from_str(&response).unwrap();
    assert_eq!(
        client
            .put(&url)
            .json(&json!({"revision":"stale","programs":doc["programs"]}))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    assert!(
        client
            .get(format!(
                "http://{address}/api/v1/definitions/unknown/programs"
            ))
            .send()
            .await
            .unwrap()
            .status()
            .is_client_error()
    );
    server.abort();
}

// 本机文件配置经持久化变成隔离只读挂载，实际程序读取配置；非法文件不覆盖有效版本。
#[tokio::test]
async fn editor_native_files_are_mounted_and_started() {
    let f = Fixture::new(
        json!([{"id":"source","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    f.write("native-config.json", json!({"value":"editor-configured"}));
    let o = service(&f);
    let doc = o.programs("fixture:unversioned").unwrap();
    let programs=serde_json::from_value(json!([{
        "id":"control","purpose":"control","execution":{"kind":"native"},"command":null,
        "native_launch":{"executable":"/usr/bin/python3","configuration":f.root.join("native-config.json"),
            "arguments":["-c","import sys,pathlib; assert pathlib.Path(sys.argv[1]).read_text().find('editor-configured') >= 0; pathlib.Path('/work/control.ready').touch(); import time; time.sleep(60)"]},
        "ready_file":"/work/control.ready","startup_timeout_ms":3000
    }])).unwrap();
    // Python consumes --config itself; use a fixture executable honoring the same launch contract instead.
    let script = f.root.join("native-program");
    std::fs::write(&script,"#!/usr/bin/python3\nimport sys,pathlib,time\nassert sys.argv[1]=='--config'\nassert 'editor-configured' in pathlib.Path(sys.argv[2]).read_text()\npathlib.Path('/work/control.ready').touch()\ntime.sleep(60)\n").unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut programs: Vec<arena_runtime::programs::Spec> = programs;
    programs[0].native_launch.as_mut().unwrap().executable = script;
    programs[0]
        .native_launch
        .as_mut()
        .unwrap()
        .arguments
        .clear();
    let saved = o
        .save_programs(
            "fixture:unversioned",
            Save {
                revision: doc.revision,
                programs,
            },
        )
        .unwrap();
    let mut bad = saved.programs.clone();
    bad[0].native_launch.as_mut().unwrap().executable = "/dev/null".into();
    assert!(
        o.save_programs(
            "fixture:unversioned",
            Save {
                revision: saved.revision.clone(),
                programs: bad
            }
        )
        .is_err()
    );
    assert_eq!(
        o.programs("fixture:unversioned").unwrap().revision,
        saved.revision
    );
    complete(&o, Command::Start).await;
    assert!(o.status().scene.robots[0].programs_running);
    complete(&o, Command::Stop).await;
}

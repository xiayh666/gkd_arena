//! The hosted editor can reach only a loopback desktop simulation. These
//! tests use temporary fixtures and never need a display or a real CAN device.
mod support;
use arena_core::{OperationState, ScenePhase};
use arena_runtime::{Command, Operations};
use serde_json::{Value, json};
use std::time::Duration;
use support::Fixture;

fn fixture() -> (Fixture, Operations) {
    let f = Fixture::new(json!([{"id":"sleep","command":["/usr/bin/sleep","30"]}]), 1);
    let ops = Operations::new(
        arena_config::load(f.root.join("platform.json")).unwrap(),
        arena_robot_runtime::Options {
            worker_binary: env!("CARGO_BIN_EXE_arena-runtime").into(),
            state_directory: f.root.join("state"),
            log_filter: "error".into(),
            log_json: false,
        },
    );
    (f, ops)
}

#[tokio::test]
async fn desktop_exposes_no_shared_project_writes_or_unbound_control() {
    let (_f, ops) = fixture();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let addr = listener.local_addr().unwrap();
    let app = arena_runtime::desktop::router(ops.clone(), addr.port());
    let serving = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!("http://{addr}/api/v1");
    let origin = "https://arena.xiayh.com.cn";
    let desktop = |r: reqwest::RequestBuilder| {
        r.header("origin", origin)
            .header("x-arena-desktop", "arena-desktop-v1")
    };
    let status = format!("{url}/status");
    let preflight = http
        .request(reqwest::Method::OPTIONS, &status)
        .header("origin", origin)
        .header("Access-Control-Request-Method", "GET")
        .header("Access-Control-Request-Headers", "X-Arena-Desktop")
        .send()
        .await
        .unwrap();
    assert_eq!(preflight.status(), 204);
    assert_eq!(preflight.headers()["access-control-allow-origin"], origin);
    assert_eq!(http.get(&status).send().await.unwrap().status(), 403);
    assert_eq!(
        http.get(&status)
            .header("origin", origin)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        http.get(&status)
            .header("origin", "https://other.invalid")
            .header("x-arena-desktop", "arena-desktop-v1")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        desktop(http.get(&status))
            .header("host", "example.invalid")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let current = desktop(http.get(&status))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(current["protocol"], "arena-desktop-v1");
    assert!(current["binding"].is_null());
    for path in [
        "project",
        "projects/debug",
        "directory",
        "definitions/test/programs",
    ] {
        assert_eq!(
            desktop(http.get(format!("{url}/{path}")))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    for path in [
        "scene/stop",
        "robots/robot-0/remotes/test",
        "robots/robot-0/programs/sleep/restart",
    ] {
        assert_eq!(
            desktop(http.post(format!("{url}/{path}")))
                .header("x-arena-run", "stale")
                .send()
                .await
                .unwrap()
                .status(),
            409
        );
    }
    let launch = format!("{url}/scene/start");
    let mut doc = ops.scene_document("debug").unwrap();
    doc.document.robots[0].model_revision = Some("missing".into());
    let mut request =
        json!({"project":"debug","key":"debug","document":doc.document,"revision":doc.revision});
    assert_eq!(
        desktop(http.post(&launch))
            .json(&request)
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    request["command"] = json!("unsupported");
    assert_eq!(
        desktop(http.post(&launch))
            .json(&request)
            .send()
            .await
            .unwrap()
            .status(),
        422
    );
    assert_eq!(ops.status().scene.phase, ScenePhase::Configured);
    serving.abort();
}

#[tokio::test]
async fn cancelled_launch_reclaims_the_owned_scene_and_finishes_both_operations() {
    let (_f, ops) = fixture();
    let start = ops.submit(Command::Start).unwrap();
    let stop = ops.request_stop().unwrap();
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let result = ops.operation(&stop.id).unwrap();
            if result.state == OperationState::Completed {
                break;
            }
            assert_ne!(result.state, OperationState::Failed);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        ops.operation(&start.id).unwrap().state,
        OperationState::Failed
    );
    let scene = ops.status().scene;
    assert_eq!(scene.phase, ScenePhase::Stopped);
    assert!(!scene.physics_running && scene.robots.iter().all(|r| !r.environment_running));
    ops.shutdown().await.unwrap();
}

#[tokio::test]
async fn project_scoped_document_access_leaves_the_loaded_revision_untouched() {
    let (_f, ops) = fixture();
    let before = ops.workspace().unwrap();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let addr = listener.local_addr().unwrap();
    let app = arena_runtime::router(ops.clone());
    let serving = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let project = format!("http://{addr}/api/v1/projects/debug");
    let data = http
        .get(&project)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(data["id"], "debug");
    let url = format!("{project}/scenes/debug");
    let mut doc = http
        .get(&url)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    doc["document"]["robots"][0]["translation_m"][0] = json!(1.25);
    assert!(
        http.post(format!("{url}/validate"))
            .json(&doc["document"])
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    let body = json!({"document":doc["document"],"revision":doc["revision"]});
    assert!(
        http.put(&url)
            .json(&body)
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    assert_eq!(
        ops.workspace().unwrap().loaded_revision,
        before.loaded_revision
    );
    assert_ne!(
        ops.scene_document("debug").unwrap().revision,
        before.loaded_revision
    );
    assert_eq!(ops.status().scene.phase, ScenePhase::Configured);
    serving.abort();
}

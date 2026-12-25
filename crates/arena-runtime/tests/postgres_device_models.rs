mod support;
use arena_runtime::{Operations, device_models};
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc};
use support::Fixture;

async fn connect(url: &str) -> Arc<arena_storage::Postgres> {
    let url = url.to_owned();
    tokio::task::spawn_blocking(move || Arc::new(device_models::database_connect(&url).unwrap()))
        .await
        .unwrap()
}
async fn serve(
    f: &Fixture,
    storage: Arc<arena_storage::Postgres>,
) -> (String, tokio::task::JoinHandle<()>) {
    let o = Operations::with_storage(
        arena_config::load(f.root.join("platform.json")).unwrap(),
        arena_robot_runtime::Options {
            worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
            state_directory: f.root.join("state"),
            log_filter: "info".into(),
            log_json: false,
        },
        Some(storage),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let root = format!("http://{}/api/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        axum::serve(listener, arena_runtime::router(o))
            .await
            .unwrap()
    });
    (root, server)
}
async fn document(client: &reqwest::Client, root: &str) -> Value {
    client
        .get(format!("{root}/device-models"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap()
}
async fn sql(url: &str, statement: &'static str) -> i64 {
    let url = url.to_owned();
    tokio::task::spawn_blocking(move || {
        postgres::Client::connect(&url, postgres::NoTls)
            .unwrap()
            .query_one(statement, &[])
            .unwrap()
            .get(0)
    })
    .await
    .unwrap()
}
// 真实数据库验证HTTP业务、跨连接竞争、重启、历史保留、导入回滚及故障不降级。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a disposable empty PostgreSQL database via ARENA_TEST_DATABASE_URL"]
async fn postgres_business_storage() {
    let url = std::env::var("ARENA_TEST_DATABASE_URL")
        .expect("explicit disposable PostgreSQL database required");
    let f = Fixture::new(json!([{"id":"observe","command":["/bin/true"]}]), 1);
    let storage = connect(&url).await;
    let (root, server) = serve(&f, storage.clone()).await;
    let (root2, server2) = serve(&f, connect(&url).await).await;
    let client = reqwest::Client::new();
    let original = document(&client, &root).await;
    assert_eq!(
        original["models"].as_array().unwrap().len(),
        arena_devices::builtin_models().len()
    );
    // Shipped profiles remain immutable, but library visibility is editable and persists across seed.
    let builtin_entry = &original["models"][0];
    let builtin_key = builtin_entry["definition"]["name"].as_str().unwrap();
    assert_eq!(
        client
            .delete(format!("{root}/device-models/{builtin_key}"))
            .json(&json!({"revision":builtin_entry["revision"]}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert!(
        !document(&client, &root).await["models"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["definition"]["name"] == builtin_key)
    );
    let reseeded = connect(&url).await;
    assert!(
        !reseeded
            .list()
            .unwrap()
            .iter()
            .any(|m| m.definition.name == builtin_key)
    );
    assert_eq!(
        client
            .post(format!("{root}/device-models/restore-builtins"))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(document(&client, &root).await, original);
    let mut definition = original["models"][0]["definition"].clone();
    let builtin = definition["name"].as_str().unwrap().to_owned();
    definition["name"] = json!("PG_Drive");
    definition["product_key"] = json!("dji-m3508");
    let target = format!("{root}/device-models/PG_Drive");
    let target2 = format!("{root2}/device-models/PG_Drive");
    let body = json!({"revision":null,"definition":definition});
    let (a, b) = tokio::join!(
        client.put(&target).json(&body).send(),
        client.put(&target2).json(&body).send()
    );
    let a = a.unwrap();
    let b = b.unwrap();
    assert_eq!(
        [a.status().as_u16(), b.status().as_u16()]
            .iter()
            .filter(|&&s| s == 200)
            .count(),
        1
    );
    assert_eq!(
        [a.status().as_u16(), b.status().as_u16()]
            .iter()
            .filter(|&&s| s == 409)
            .count(),
        1
    );
    let saved: Value = if a.status().is_success() { a } else { b }
        .json()
        .await
        .unwrap();
    let revision = saved["revision"].as_str().unwrap().to_owned();
    let mut d1 = definition.clone();
    d1["command_limit"] = json!(500.0);
    let mut d2 = definition.clone();
    d2["command_limit"] = json!(600.0);
    let (a, b) = tokio::join!(
        client
            .put(&target)
            .json(&json!({"revision":revision,"definition":d1}))
            .send(),
        client
            .put(&target2)
            .json(&json!({"revision":revision,"definition":d2}))
            .send()
    );
    let a = a.unwrap();
    let b = b.unwrap();
    assert_eq!(
        [a.status().as_u16(), b.status().as_u16()]
            .iter()
            .filter(|&&s| s == 200)
            .count(),
        1
    );
    assert_eq!(
        [a.status().as_u16(), b.status().as_u16()]
            .iter()
            .filter(|&&s| s == 409)
            .count(),
        1
    );
    let updated: Value = if a.status().is_success() { a } else { b }
        .json()
        .await
        .unwrap();
    // SQL-backed details retain both immutable revisions and explicitly report empty usage.
    let details: Value = client
        .get(format!("{target}/details"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(details["history"].as_array().unwrap().len(), 2);
    assert_eq!(details["history"][0]["revision"], updated["revision"]);
    assert_eq!(details["history"][0]["is_current"], true);
    assert_eq!(details["history"][1]["definition"], definition);
    assert_eq!(details["usage"], json!([]));
    assert_eq!(details["usage_available"], true);
    assert_eq!(details["history_available"], true);
    assert_eq!(
        client
            .get(format!("{root}/device-models/Unknown/details"))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let mut invalid = updated["definition"].clone();
    invalid["protocol"] = json!("unknown");
    assert_eq!(
        client
            .put(&target)
            .json(&json!({"revision":updated["revision"],"definition":invalid}))
            .send()
            .await
            .unwrap()
            .status(),
        400
    );
    assert_eq!(
        client
            .put(format!("{root}/device-models/{builtin}"))
            .json(&json!({"revision":null,"definition":original["models"][0]["definition"]}))
            .send()
            .await
            .unwrap()
            .status(),
        400
    );
    // Restart the application service and open a fresh database connection.
    server.abort();
    server2.abort();
    let (root, server) = serve(&f, connect(&url).await).await;
    let doc = document(&client, &root).await;
    assert!(
        doc["models"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m == &updated)
    );
    assert_eq!(
        client
            .get(format!("{root}/catalog"))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let target = format!("{root}/device-models/PG_Drive");
    assert_eq!(
        client
            .delete(&target)
            .json(&json!({"revision":"stale"}))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    assert_eq!(
        client
            .delete(&target)
            .json(&json!({"revision":updated["revision"]}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert!(
        !document(&client, &root).await["models"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["definition"]["name"] == "PG_Drive")
    );
    assert_eq!(sql(&url,"SELECT count(*) FROM arena_catalog.device_model_revision r JOIN arena_catalog.device_model m ON m.id=r.device_model_id WHERE m.model_key='PG_Drive'").await,2);
    let deleted: Value = client
        .get(format!("{target}/details"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["history"].as_array().unwrap().len(), 2);
    // Explicit creation after deletion restores the identity; old snapshots remain immutable.
    assert_eq!(
        client
            .put(&target)
            .json(&body)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let mut imported = definition.clone();
    imported["name"] = json!("Imported");
    let bytes = serde_json::to_vec(&vec![imported.clone()]).unwrap();
    let copy = storage.clone();
    let again = bytes.clone();
    assert_eq!(
        tokio::task::spawn_blocking(move || device_models::database_import(&copy, &again).unwrap())
            .await
            .unwrap(),
        1
    );
    let copy = storage.clone();
    assert_eq!(
        tokio::task::spawn_blocking(move || device_models::database_import(&copy, &bytes).unwrap())
            .await
            .unwrap(),
        0
    );
    let mut new = definition.clone();
    new["name"] = json!("Must_Rollback");
    imported["command_limit"] = json!(700.0);
    let bytes = serde_json::to_vec(&vec![new, imported]).unwrap();
    let copy = storage.clone();
    assert!(
        tokio::task::spawn_blocking(move || device_models::database_import(&copy, &bytes))
            .await
            .unwrap()
            .is_err()
    );
    assert_eq!(
        sql(
            &url,
            "SELECT count(*) FROM arena_catalog.device_model WHERE model_key='Must_Rollback'"
        )
        .await,
        0
    );
    // CLI export/import uses only public custom-model JSON and refuses accidental overwrite.
    let export = f.root.join("public-models.json");
    let binary = env!("CARGO_BIN_EXE_arena-runtime");
    let output = std::process::Command::new(binary)
        .arg("--export-device-models")
        .arg(&export)
        .env("ARENA_DATABASE_URL", &url)
        .output()
        .unwrap();
    assert!(output.status.success(), "export failed");
    let models: Vec<arena_devices::ModelDefinition> =
        serde_json::from_slice(&std::fs::read(&export).unwrap()).unwrap();
    assert_eq!(models.len(), 2);
    assert!(
        std::process::Command::new(binary)
            .arg("--import-device-models")
            .arg(&export)
            .env("ARENA_DATABASE_URL", &url)
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(
        !std::process::Command::new(binary)
            .arg("--export-device-models")
            .arg(&export)
            .env("ARENA_DATABASE_URL", &url)
            .output()
            .unwrap()
            .status
            .success()
    );
    // Holding the writer lock forces a real database timeout: HTTP 503, no JSON fallback.
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let lock_url = url.clone();
    let blocker = tokio::task::spawn_blocking(move || {
        let mut client = postgres::Client::connect(&lock_url, postgres::NoTls).unwrap();
        client
            .query_one("SELECT pg_advisory_lock(18386331105313858::bigint)", &[])
            .unwrap();
        ready_tx.send(()).unwrap();
        let _ = release_rx.recv();
    });
    ready_rx.recv().unwrap();
    let mut locked = definition.clone();
    locked["name"] = json!("Locked");
    let response = client
        .put(format!("{root}/device-models/Locked"))
        .json(&json!({"revision":null,"definition":locked}))
        .send()
        .await
        .unwrap();
    release_tx.send(()).unwrap();
    blocker.await.unwrap();
    assert_eq!(response.status(), 503);
    assert_eq!(
        response.json::<Value>().await.unwrap()["code"],
        "database_unavailable"
    );
    assert_eq!(
        sql(
            &url,
            "SELECT count(*) FROM arena_catalog.device_model WHERE model_key='Locked'"
        )
        .await,
        0
    );
    assert_eq!(
        client
            .get(format!("{root}/device-models"))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    // No file-mode model document may have been created by PostgreSQL operations.
    let editor = f.root.join("state/editor");
    if editor.exists() {
        for dir in std::fs::read_dir(editor).unwrap() {
            assert!(!dir.unwrap().path().join("device-models.json").exists());
        }
    }
    server.abort();
}

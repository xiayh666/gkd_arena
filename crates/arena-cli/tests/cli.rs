use std::{path::Path, process::Command};

// CLI 使用与服务相同的加载器，配置可从任意工作目录加载。
#[test]
fn validate_from_another_working_directory() {
    let config = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../configs/platform.json");
    let result = Command::new(env!("CARGO_BIN_EXE_arena"))
        .current_dir(std::env::temp_dir())
        .args(["validate", "--config"])
        .arg(config)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let status: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(status["scene"]["phase"], "configured");
    assert_eq!(status["scene"]["physics_running"], false);
}

// 文件不存在时必须返回非零退出码，不能报告验证通过。
#[test]
fn invalid_configuration_fails() {
    let result = Command::new(env!("CARGO_BIN_EXE_arena"))
        .args(["validate", "--config", "/nonexistent/arena-platform.json"])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
}

// CLI status 必须通过真实 HTTP 服务读取状态，而非重新加载本地配置。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_reads_running_management_service() {
    let config = arena_config::load(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../configs/platform.json"),
    )
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            arena_runtime::router(arena_runtime::Operations::new(
                config,
                arena_robot_runtime::Options::local().unwrap(),
            )),
        )
        .await
        .unwrap()
    });
    let result = tokio::task::spawn_blocking(move || {
        Command::new(env!("CARGO_BIN_EXE_arena"))
            .args(["status", "--url", &format!("http://{address}")])
            .output()
            .unwrap()
    })
    .await
    .unwrap();
    server.abort();
    let _ = server.await;
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let status: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(status["scene"]["id"], "debug");
    assert_eq!(status["scene"]["robots"].as_array().unwrap().len(), 2);
    assert_eq!(status["scene"]["physics_running"], false);
}

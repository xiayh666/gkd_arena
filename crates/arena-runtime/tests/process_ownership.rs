mod support;
use arena_runtime::{Command, Operations};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use support::Fixture;
// 生命周期操作结束后Tokio阻塞线程可以退休，所拥有机器人进程必须继续运行。
#[test]
fn robot_survives_retirement_of_tokio_blocking_thread() {
    let f = Fixture::new(
        serde_json::json!([{"id":"control","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_keep_alive(Duration::from_millis(30))
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let service = Operations::new(
            arena_config::load(f.root.join("platform.json")).unwrap(),
            arena_robot_runtime::Options {
                worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
                state_directory: f.root.join("state"),
                log_filter: "info".into(),
                log_json: false,
            },
        );
        let op = service.submit(Command::Start).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let result = service.operation(&op.id).unwrap();
            if result.state == arena_core::OperationState::Completed {
                break;
            }
            assert_ne!(
                result.state,
                arena_core::OperationState::Failed,
                "{:?}",
                result.message
            );
            assert!(Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
        let status = service.status();
        assert!(
            status.scene.robots[0].environment_running,
            "{:?}",
            status.scene.robots[0].failure
        );
        assert!(status.scene.robots[0].programs_running);
        service.shutdown().await.unwrap();
    });
}

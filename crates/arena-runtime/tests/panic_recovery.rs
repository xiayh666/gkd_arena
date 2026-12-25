mod support;
use arena_core::OperationState;
use arena_robot_runtime::Options;
use arena_runtime::{Command, OperationError, Operations};
use serde_json::json;
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tracing_subscriber::{Layer, layer::Context, prelude::*};

struct PanicOnce(AtomicBool);
impl<S: tracing::Subscriber> Layer<S> for PanicOnce {
    fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
        // Inject an unwind while the real SceneRuntime lock and scene ownership lock are held.
        if event.metadata().target() == "arena_robot_runtime"
            && event.metadata().fields().field("generation").is_some()
            && !self.0.swap(true, Ordering::SeqCst)
        {
            panic!("injected lifecycle panic");
        }
    }
}

// 后台执行 panic 后操作必须进入 failed，释放资源，并拒绝继续使用不确定的运行核心。
#[tokio::test]
async fn background_panic_completes_record_and_closes_admission() {
    tracing_subscriber::registry()
        .with(PanicOnce(AtomicBool::new(false)))
        .init();
    let fixture = support::Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    let operations = Operations::new(
        arena_config::load(fixture.root.join("platform.json")).unwrap(),
        Options {
            worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
            state_directory: fixture.root.join("state"),
            log_filter: "off".into(),
            log_json: false,
        },
    );
    let started = operations.submit(Command::Start).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let result = operations.operation(&started.id).unwrap();
        if result.state == OperationState::Failed {
            assert!(result.message.unwrap().contains("panicked"));
            break;
        }
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(
        operations.submit(Command::Stop).unwrap_err(),
        OperationError::Unavailable
    );
    assert!(
        operations
            .status()
            .scene
            .robots
            .iter()
            .all(|r| !r.environment_running)
    );
    operations.shutdown().await.unwrap();
    // A separate healthy owner can obtain the same scene lock after cleanup.
    let mut next = fixture.manager();
    support::start(&mut next, &fixture);
    next.stop();
}

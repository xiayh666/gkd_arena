mod support;
use arena_core::OperationState;
use arena_robot_runtime::Options;
use arena_runtime::{Command, OperationError, Operations, ProgramAction};
use serde_json::json;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use support::Fixture;

fn service(fixture: &Fixture) -> Operations {
    Operations::new(
        arena_config::load(fixture.root.join("platform.json")).unwrap(),
        Options {
            worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
            state_directory: fixture.root.join("state"),
            log_filter: "info".into(),
            log_json: false,
        },
    )
}
async fn finish(operations: &Operations, id: &str) -> arena_core::Operation {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let value = operations.operation(id).unwrap();
        if matches!(
            value.state,
            OperationState::Completed | OperationState::Failed
        ) {
            return value;
        }
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

// 操作层不创建 Router 或监听端口即可完整管理场景和程序。
#[tokio::test]
async fn directly_manage_scene_without_http() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
            {"id":"observer","command":["/usr/bin/sleep","60"],"depends_on":["controller"]}
        ]),
        1,
    );
    let operations = service(&fixture);
    let start = operations.submit(Command::Start).unwrap();
    assert_eq!(
        finish(&operations, &start.id).await.state,
        OperationState::Completed
    );
    assert!(operations.status().scene.robots[0].programs_running);
    let restarted = operations
        .submit(Command::Program {
            robot: "robot-0".into(),
            program: "observer".into(),
            action: ProgramAction::Restart,
        })
        .unwrap();
    assert_eq!(
        finish(&operations, &restarted.id).await.state,
        OperationState::Completed
    );
    let stop = operations.submit(Command::Stop).unwrap();
    assert_eq!(
        finish(&operations, &stop.id).await.state,
        OperationState::Completed
    );
    assert!(!operations.status().scene.robots[0].environment_running);
    operations.shutdown().await.unwrap();
    assert_eq!(
        operations.submit(Command::Start).unwrap_err(),
        OperationError::Closing
    );
}

// 无效目标、忙碌与关闭是应用层错误，不依赖 HTTP 状态码。
#[tokio::test]
async fn admission_and_shutdown_are_transport_independent() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"ready_file":"/work/never","startup_timeout_ms":250}
        ]),
        1,
    );
    let operations = service(&fixture);
    assert_eq!(
        operations.operation("missing").unwrap_err(),
        OperationError::UnknownOperation
    );
    assert_eq!(
        operations
            .submit(Command::Program {
                robot: "missing".into(),
                program: "missing".into(),
                action: ProgramAction::Stop
            })
            .unwrap_err(),
        OperationError::UnknownProgram
    );
    let start = operations.submit(Command::Start).unwrap();
    assert_eq!(
        operations.submit(Command::Stop).unwrap_err(),
        OperationError::Busy
    );
    operations.shutdown().await.unwrap();
    assert_eq!(
        operations.operation(&start.id).unwrap().state,
        OperationState::Failed
    );
    assert!(!operations.status().scene.robots[0].environment_running);
    assert_eq!(
        operations.submit(Command::Start).unwrap_err(),
        OperationError::Closing
    );
}

// 脱离异步执行器调用时返回明确错误，不能先置 busy 再 panic。
#[test]
fn missing_executor_is_rejected_before_admission() {
    let fixture = Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    let operations = service(&fixture);
    assert_eq!(
        operations.submit(Command::Start).unwrap_err(),
        OperationError::NoExecutor
    );
}

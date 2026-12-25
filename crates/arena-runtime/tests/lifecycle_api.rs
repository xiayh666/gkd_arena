mod support;
use arena_core::{Operation, OperationState, RuntimeStatus, ScenePhase};
use serde_json::json;
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
use support::{Fixture, wait};

struct Service {
    child: Child,
    url: String,
}
impl Service {
    fn start(fixture: &Fixture) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_arena-runtime"))
            .arg("--config")
            .arg(fixture.root.join("platform.json"))
            .arg("--state-directory")
            .arg(fixture.root.join("state"))
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stderr.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let url = format!(
            "http://{}",
            line.split("address=")
                .nth(1)
                .expect("listener event has address")
                .split_whitespace()
                .next()
                .unwrap()
        );
        Self { child, url }
    }
    fn kill(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
}
impl Drop for Service {
    fn drop(&mut self) {
        if self.child.try_wait().unwrap().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
async fn snapshot(client: &reqwest::Client, service: &Service) -> RuntimeStatus {
    client
        .get(format!("{}/api/v1/status", service.url))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap()
}
async fn action(client: &reqwest::Client, service: &Service, path: &str) -> Operation {
    let response = client
        .post(format!("{}{path}", service.url))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 202);
    let operation = response.json::<Operation>().await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let operation = client
            .get(format!(
                "{}/api/v1/operations/{}",
                service.url, operation.id
            ))
            .send()
            .await
            .unwrap()
            .json::<Operation>()
            .await
            .unwrap();
        if matches!(
            operation.state,
            OperationState::Completed | OperationState::Failed
        ) {
            return operation;
        }
        assert!(Instant::now() < deadline, "operation timed out");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
fn namespace_has_processes(network: &str) -> bool {
    std::fs::read_dir("/proc").unwrap().flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .bytes()
            .all(|c| c.is_ascii_digit())
            && std::fs::read_link(entry.path().join("ns/net"))
                .is_ok_and(|value| value.to_string_lossy() == network)
    })
}

// 管理 API 操作可追踪；未知程序、代次外操作和失败都明确报告。
#[tokio::test]
async fn real_service_lifecycle_and_operation_results() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
            {"id":"observer","command":["/usr/bin/sleep","60"],"depends_on":["controller"]}
        ]),
        2,
    );
    let service = Service::start(&fixture);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let operation = action(&client, &service, "/api/v1/scene/start").await;
    assert_eq!(
        operation.state,
        OperationState::Completed,
        "{:?}{}",
        operation,
        fixture.diagnostic()
    );
    let running = snapshot(&client, &service).await;
    assert_eq!(running.scene.phase, ScenePhase::SoftwareRunning);
    assert!(!running.scene.physics_running);
    let namespaces: Vec<_> = running
        .scene
        .robots
        .iter()
        .map(|r| r.isolation.as_ref().unwrap().namespaces["net"].clone())
        .collect();
    assert_eq!(
        action(
            &client,
            &service,
            "/api/v1/robots/robot-0/programs/observer/restart"
        )
        .await
        .state,
        OperationState::Completed
    );
    assert!(snapshot(&client, &service).await.scene.robots[1].programs_running);
    assert_eq!(
        client
            .post(format!(
                "{}/api/v1/robots/robot-0/programs/unknown/start",
                service.url
            ))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        client
            .get(format!(
                "{}/api/v1/operations/previous-generation",
                service.url
            ))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        action(&client, &service, "/api/v1/scene/start").await.state,
        OperationState::Failed
    );
    assert_eq!(
        action(&client, &service, "/api/v1/scene/stop").await.state,
        OperationState::Completed
    );
    assert_eq!(
        snapshot(&client, &service).await.scene.phase,
        ScenePhase::Stopped
    );
    for namespace in namespaces {
        wait(|| !namespace_has_processes(&namespace));
    }
    assert_eq!(
        action(
            &client,
            &service,
            "/api/v1/robots/robot-0/programs/observer/start"
        )
        .await
        .state,
        OperationState::Failed
    );
}

// 管理进程遭 SIGKILL 后整套命名空间消失，脱离进程组的后代也不遗留。
#[tokio::test]
async fn manager_sigkill_reclaims_all_robot_processes_and_releases_ownership() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/python3","/opt/robot/assets/heartbeat.py"],"critical":true,"ready_file":"/work/heartbeat"}
        ]),
        2,
    );
    fixture.asset(
        "heartbeat.py",
        r#"
import os,signal,time
from pathlib import Path
if os.fork()==0:
    os.setsid(); signal.signal(signal.SIGTERM,signal.SIG_IGN)
    while True:
        Path('/work/heartbeat').write_text(str(time.time_ns()));time.sleep(.02)
while True:time.sleep(.1)
"#,
    );
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut service = Service::start(&fixture);
    let operation = action(&client, &service, "/api/v1/scene/start").await;
    assert_eq!(
        operation.state,
        OperationState::Completed,
        "{:?}{}",
        operation,
        fixture.diagnostic()
    );
    let before = snapshot(&client, &service).await;
    let namespaces: Vec<_> = before
        .scene
        .robots
        .iter()
        .map(|r| r.isolation.as_ref().unwrap().namespaces["net"].clone())
        .collect();
    service.kill();
    for namespace in namespaces {
        wait(|| !namespace_has_processes(&namespace));
    }
    let heartbeats: Vec<_> = before
        .scene
        .robots
        .iter()
        .map(|r| fixture.work(&before, &r.instance_id).join("heartbeat"))
        .collect();
    let previous: Vec<_> = heartbeats
        .iter()
        .map(|p| std::fs::read_to_string(p).unwrap())
        .collect();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(
        previous,
        heartbeats
            .iter()
            .map(|p| std::fs::read_to_string(p).unwrap())
            .collect::<Vec<_>>()
    );
    let restarted = Service::start(&fixture);
    assert_eq!(
        snapshot(&client, &restarted).await.scene.phase,
        ScenePhase::Configured
    );
    assert_eq!(
        action(&client, &restarted, "/api/v1/scene/start")
            .await
            .state,
        OperationState::Completed
    );
    let after = snapshot(&client, &restarted).await;
    assert_ne!(
        before.scene.robots[0]
            .isolation
            .as_ref()
            .unwrap()
            .generation,
        after.scene.robots[0].isolation.as_ref().unwrap().generation
    );
    assert_eq!(
        action(&client, &restarted, "/api/v1/scene/stop")
            .await
            .state,
        OperationState::Completed
    );
}

// 同时发生的启停不得竞争修改同一场景；状态接口在等待就绪时仍可读取。
#[tokio::test]
async fn concurrent_operations_are_rejected_without_blocking_status() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"ready_file":"/work/never","startup_timeout_ms":450}
        ]),
        1,
    );
    let service = Service::start(&fixture);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let queued = client
        .post(format!("{}/api/v1/scene/start", service.url))
        .send()
        .await
        .unwrap();
    assert_eq!(queued.status(), 202);
    let operation = queued.json::<Operation>().await.unwrap();
    assert_eq!(
        client
            .post(format!("{}/api/v1/scene/stop", service.url))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    let begin = Instant::now();
    let _ = snapshot(&client, &service).await;
    assert!(begin.elapsed() < Duration::from_millis(400));
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let result = client
            .get(format!(
                "{}/api/v1/operations/{}",
                service.url, operation.id
            ))
            .send()
            .await
            .unwrap()
            .json::<Operation>()
            .await
            .unwrap();
        if result.state == OperationState::Failed {
            break;
        }
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

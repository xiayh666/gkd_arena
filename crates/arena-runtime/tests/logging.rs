mod support;
use arena_core::{Operation, OperationState};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use support::Fixture;

async fn execute(client: &reqwest::Client, url: &str, path: &str) -> Operation {
    let result = client.post(format!("{url}{path}")).send().await.unwrap();
    assert_eq!(result.status(), 202);
    let operation = result.json::<Operation>().await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let result = client
            .get(format!("{url}/api/v1/operations/{}", operation.id))
            .send()
            .await
            .unwrap()
            .json::<Operation>()
            .await
            .unwrap();
        if matches!(
            result.state,
            OperationState::Completed | OperationState::Failed
        ) {
            return result;
        }
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
}
fn json_lines(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|line| {
            serde_json::from_str(line).unwrap_or_else(|_| panic!("invalid JSON log line: {line}"))
        })
        .collect()
}
fn contains_context(value: &Value, key: &str, expected: &str) -> bool {
    match value {
        Value::Object(fields) => {
            fields.get(key).is_some_and(|v| v == expected)
                || fields.values().any(|v| contains_context(v, key, expected))
        }
        Value::Array(values) => values.iter().any(|v| contains_context(v, key, expected)),
        _ => false,
    }
}

// JSON 日志限定 stderr，阻塞任务与独立 Worker 保持同一 operation_id，且不输出程序参数中的敏感值。
#[tokio::test]
async fn json_logs_correlate_parent_and_worker_without_polluting_protocol() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true,"environment":{"TOKEN":"private-fixture-value"}}
        ]),
        1,
    );
    let stderr = fixture.root.join("service.log");
    let stdout = fixture.root.join("service.stdout");
    let mut child = Command::new(env!("CARGO_BIN_EXE_arena-runtime"))
        .args(["--config"])
        .arg(fixture.root.join("platform.json"))
        .arg("--state-directory")
        .arg(fixture.root.join("state"))
        .args(["--log-format", "json", "--log-filter", "debug"])
        .stdout(File::create(&stdout).unwrap())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut reader = BufReader::new(child.stderr.take().unwrap());
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let first: Value = serde_json::from_str(&line).unwrap();
    let address = first["fields"]["address"].as_str().unwrap();
    let url = format!("http://{address}");
    let log_thread = {
        let stderr = stderr.clone();
        std::thread::spawn(move || {
            use std::io::Write;
            let mut file = File::create(stderr).unwrap();
            file.write_all(line.as_bytes()).unwrap();
            for line in reader.lines() {
                writeln!(file, "{}", line.unwrap()).unwrap();
            }
        })
    };
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let started = execute(&client, &url, "/api/v1/scene/start").await;
    let status: Value = client
        .get(format!("{url}/api/v1/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        execute(&client, &url, "/api/v1/scene/stop").await.state,
        OperationState::Completed
    );
    child.kill().unwrap();
    child.wait().unwrap();
    log_thread.join().unwrap();
    assert_eq!(
        started.state,
        OperationState::Completed,
        "{:?}{}",
        started,
        fixture.diagnostic()
    );
    assert!(std::fs::read(stdout).unwrap().is_empty());
    let parent = json_lines(&stderr);
    assert!(
        parent
            .iter()
            .any(|value| value["fields"]["message"] == "operation completed"
                && contains_context(value, "operation_id", &started.id))
    );
    let generation = status["scene"]["robots"][0]["isolation"]["generation"]
        .as_str()
        .unwrap();
    let worker_log = fixture
        .root
        .join("state/debug")
        .join(generation)
        .join("robot-0/worker.stderr.log");
    let worker = json_lines(&worker_log);
    assert!(
        worker
            .iter()
            .any(|value| value["fields"]["message"] == "program started"
                && contains_context(value, "operation_id", &started.id)
                && contains_context(value, "robot_id", "robot-0")
                && contains_context(value, "program_id", "controller"))
    );
    assert!(
        !std::fs::read_to_string(&stderr)
            .unwrap()
            .contains("private-fixture-value")
    );
    assert!(
        !std::fs::read_to_string(worker_log)
            .unwrap()
            .contains("private-fixture-value")
    );
}

// 过滤器关闭日志时 Worker stdout 仍为合法逐行 JSON，不能混入 tracing。
#[test]
fn log_filter_and_worker_stdout_contract() {
    use std::io::Write;
    let fixture = Fixture::new(
        json!([{"id":"controller","command":["/usr/bin/sleep","60"]}]),
        1,
    );
    let loaded = arena_config::load(fixture.root.join("platform.json")).unwrap();
    let bootstrap = arena_robot_runtime::protocol::Bootstrap {
        scheduled_programs: Default::default(),
        generation: "logging-test".into(),
        device_link: None,
        context: Default::default(),
        host_namespaces: arena_robot_runtime::worker::namespaces().unwrap(),
        definition: loaded.robots[0].definition.clone(),
    };
    // Deliberately refused on host before creating devices. Error is stderr, protocol stdout stays empty.
    let mut child = Command::new(env!("CARGO_BIN_EXE_arena-runtime"))
        .args([
            "--worker-mode",
            "--log-filter",
            "off",
            "--log-format",
            "json",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    serde_json::to_writer(&mut input, &bootstrap).unwrap();
    input.write_all(b"\n").unwrap();
    drop(input);
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.is_empty());
}

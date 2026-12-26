//! On-demand, bounded inference for the optional offline obstacle experiment.
use crate::Operations;
use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{Mutex, Semaphore},
};
static INFERENCE: Semaphore = Semaphore::const_new(1);
static WORKER: Mutex<Option<Worker>> = Mutex::const_new(None);
struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}
impl Worker {
    fn start() -> std::io::Result<Self> {
        let script = crate::workbench::tools_dir().join("navigation/obstacle_simulation.py");
        let python =
            std::env::var_os("ARENA_EXPERIMENT_PYTHON").unwrap_or_else(|| "python3".into());
        let mut child = Command::new(python)
            .arg(script)
            .arg("--serve")
            .env("OPENBLAS_NUM_THREADS", "2")
            .env("OMP_NUM_THREADS", "2")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        Ok(Self {
            input: child.stdin.take().expect("piped stdin"),
            output: BufReader::new(child.stdout.take().expect("piped stdout")),
            child,
        })
    }
    async fn request(&mut self, input: &Simulation) -> std::io::Result<Vec<u8>> {
        // A dead worker is discarded; no response from a previous generation is reused.
        if self.child.try_wait()?.is_some() {
            return Err(std::io::Error::other("worker exited"));
        }
        let mut request = serde_json::to_vec(input)?;
        request.push(b'\n');
        self.input.write_all(&request).await?;
        self.input.flush().await?;
        let size = self.output.read_u32_le().await? as u64;
        if !(16..=MAX_BYTES).contains(&size) {
            return Err(std::io::Error::other("experiment output limit"));
        }
        let mut bytes = vec![0; size as usize];
        self.output.read_exact(&mut bytes).await?;
        Ok(bytes)
    }
}

const MAX_BYTES: u64 = 24 * 1024 * 1024;
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Simulation {
    density: f64,
    seed: u32,
}
impl Simulation {
    fn valid(&self) -> bool {
        self.density.is_finite() && (0.0..=200.0).contains(&self.density)
    }
}
fn failure(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({"message":message}))).into_response()
}
pub(crate) async fn simulate(
    State(operations): State<Operations>,
    Json(input): Json<Simulation>,
) -> Response {
    if !input.valid() {
        return failure(
            StatusCode::BAD_REQUEST,
            "噪点密度须在 0 至 200 点/平方米之间",
        );
    }
    if operations.status().scene.physics_running {
        return failure(StatusCode::CONFLICT, "请停止物理仿真后再运行离线噪点推演");
    }
    let Ok(_permit) = INFERENCE.try_acquire() else {
        return failure(
            StatusCode::TOO_MANY_REQUESTS,
            "已有推演正在运行，请稍后再试",
        );
    };
    let cached = WORKER.lock().await.take();
    // The first request also loads Python, the field sample and model weights.
    // Reused workers only need the original computation budget.
    let timeout = Duration::from_secs(if cached.is_some() { 30 } else { 90 });
    let mut worker = match cached.map(Ok).unwrap_or_else(Worker::start) {
        Ok(worker) => worker,
        Err(_) => return failure(StatusCode::SERVICE_UNAVAILABLE, "无法启动实验推理程序"),
    };
    // Move the worker into the future: timeout or cancellation kills it, so a
    // subsequent request cannot consume an abandoned request's partial reply.
    let work = async move {
        let bytes = worker.request(&input).await?;
        Ok::<_, std::io::Error>((worker, bytes))
    };
    match tokio::time::timeout(timeout, work).await {
        Ok(Ok((worker, bytes))) => {
            *WORKER.lock().await = Some(worker);
            (
                [
                    (header::CONTENT_TYPE, "application/octet-stream"),
                    (header::CACHE_CONTROL, "no-store"),
                ],
                bytes,
            )
                .into_response()
        }
        Err(_) => failure(
            StatusCode::GATEWAY_TIMEOUT,
            "推演超时，请降低噪点密度后重试",
        ),
        _ => failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "实验推理失败，请检查实验权重、样本和 Python 依赖是否就绪",
        ),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    // 高密度、非有限数和负数不得启动昂贵的推理进程。
    #[test]
    fn validates_density() {
        for density in [0., 40., 200.] {
            assert!(Simulation { density, seed: 1 }.valid());
        }
        for density in [-1., 201., f64::NAN, f64::INFINITY] {
            assert!(!Simulation { density, seed: 1 }.valid());
        }
    }
    // 客户端不能传入命令路径、未知参数或越界随机种子。
    #[test]
    fn strict_request() {
        assert!(
            serde_json::from_str::<Simulation>(r#"{"density":40,"seed":1,"command":"arbitrary"}"#)
                .is_err()
        );
        assert!(serde_json::from_str::<Simulation>(r#"{"density":40,"seed":4294967296}"#).is_err());
    }
}

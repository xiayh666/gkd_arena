use anyhow::{Context, Result, bail, ensure};
use arena_core::{
    API_VERSION, ApiError, Operation, OperationState, RemoteReply, RemoteRequest, RuntimeStatus,
};
use clap::{Parser, Subcommand, ValueEnum};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

const DEFAULT_URL: &str = "http://127.0.0.1:17900";
#[derive(Parser)]
#[command(name = "arena", about = "GKD Arena management CLI")]
struct Args {
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, ValueEnum)]
enum SceneAction {
    Start,
    Stop,
}
#[derive(Clone, ValueEnum)]
enum ProgramAction {
    Start,
    Stop,
    Restart,
}
#[derive(Subcommand)]
enum Command {
    /// Validate configuration without starting any process.
    Validate {
        #[arg(long)]
        config: PathBuf,
    },
    /// Read management, environment and program state; physics is reported separately.
    Status {
        #[arg(long, default_value = DEFAULT_URL)]
        url: String,
    },
    /// Start or stop the scene, its Webots world and isolated robot programs.
    Scene {
        action: SceneAction,
        #[arg(long, default_value = DEFAULT_URL)]
        url: String,
    },
    /// Manage one program; stopping a critical program stops its robot's software stack.
    Program {
        action: ProgramAction,
        #[arg(long)]
        robot: String,
        #[arg(long)]
        program: String,
        #[arg(long, default_value = DEFAULT_URL)]
        url: String,
    },
    /// Send a bounded generic remote input. The CLI owns and releases its receiver lease.
    Remote {
        #[arg(long)]
        robot: String,
        #[arg(long)]
        receiver: String,
        /// JSON array: five channels, two switches, three mouse axes, two buttons, key mask.
        #[arg(long)]
        values: String,
        #[arg(long, default_value_t = 1000)]
        duration_ms: u64,
        #[arg(long, default_value = DEFAULT_URL)]
        url: String,
    },
    /// Inspect an asynchronous lifecycle operation.
    Operation {
        id: String,
        #[arg(long, default_value = DEFAULT_URL)]
        url: String,
    },
}
fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .no_proxy()
        .build()?)
}
async fn decode<T: serde::de::DeserializeOwned>(response: reqwest::Response) -> Result<T> {
    if !response.status().is_success() {
        let status = response.status();
        let body = response.json::<ApiError>().await;
        match body {
            Ok(error) => bail!("{}: {}", error.code, error.message),
            Err(_) => bail!("management HTTP error {status}"),
        }
    }
    response.json().await.context("decode management response")
}
async fn execute(url: &str, path: &str) -> Result<Operation> {
    let client = client()?;
    let base = url.trim_end_matches('/');
    let mut operation: Operation = decode(
        client
            .post(format!("{base}{path}"))
            .send()
            .await
            .context("connect to arena-runtime")?,
    )
    .await?;
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        match operation.state {
            OperationState::Completed => return Ok(operation),
            OperationState::Failed => bail!(
                "operation {} failed: {}",
                operation.id,
                operation.message.unwrap_or_default()
            ),
            _ => {}
        }
        ensure!(
            Instant::now() < deadline,
            "operation {} is still running; inspect it with arena operation",
            operation.id
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
        operation = decode(
            client
                .get(format!("{base}/api/v1/operations/{}", operation.id))
                .send()
                .await?,
        )
        .await?;
    }
}
fn print(value: &impl serde::Serialize) -> Result<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}
#[tokio::main]
async fn main() -> Result<()> {
    match Args::parse().command {
        Command::Validate { config } => {
            let (_, platform) = arena_config::load_platform(&config)?;
            if platform.catalog.is_some() {
                let binary = std::env::current_exe()?.with_file_name("arena-runtime");
                let status = std::process::Command::new(binary)
                    .arg("--validate")
                    .arg("--config")
                    .arg(config)
                    .status()
                    .context("run database configuration validator; build arena-runtime first")?;
                ensure!(status.success(), "database configuration validation failed");
            } else {
                print(&arena_config::load(config)?.status())?;
            }
        }
        Command::Status { url } => {
            let status: RuntimeStatus = decode(
                client()?
                    .get(format!("{}/api/v1/status", url.trim_end_matches('/')))
                    .send()
                    .await
                    .context("connect to arena-runtime")?,
            )
            .await?;
            ensure!(
                status.api_version == API_VERSION,
                "unsupported API version {}",
                status.api_version
            );
            print(&status)?;
        }
        Command::Scene { action, url } => {
            let action = match action {
                SceneAction::Start => "start",
                SceneAction::Stop => "stop",
            };
            print(&execute(&url, &format!("/api/v1/scene/{action}")).await?)?;
        }
        Command::Program {
            action,
            robot,
            program,
            url,
        } => {
            ensure!(
                [&robot, &program].into_iter().all(|id| !id.is_empty()
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')),
                "invalid robot or program identifier"
            );
            let action = match action {
                ProgramAction::Start => "start",
                ProgramAction::Stop => "stop",
                ProgramAction::Restart => "restart",
            };
            print(
                &execute(
                    &url,
                    &format!("/api/v1/robots/{robot}/programs/{program}/{action}"),
                )
                .await?,
            )?;
        }
        Command::Remote {
            robot,
            receiver,
            values,
            duration_ms,
            url,
        } => {
            ensure!(
                (1..=60_000).contains(&duration_ms),
                "duration must be 1..60000 ms"
            );
            ensure!(
                [&robot, &receiver].iter().all(|id| !id.is_empty()
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')),
                "invalid receiver identifier"
            );
            let values: [i32; 13] =
                serde_json::from_str(&values).context("values must contain 13 integers")?;
            let client = client()?;
            let endpoint = format!(
                "{}/api/v1/robots/{robot}/remotes/{receiver}",
                url.trim_end_matches('/')
            );
            let claimed: RemoteReply = decode(
                client
                    .post(&endpoint)
                    .json(&RemoteRequest::Claim)
                    .send()
                    .await?,
            )
            .await?;
            let lease = claimed.lease.context("receiver did not issue a lease")?;
            let result: Result<()> = async {
                let until = Instant::now() + Duration::from_millis(duration_ms);
                let mut sequence = 1;
                while Instant::now() < until {
                    let _: RemoteReply = decode(
                        client
                            .post(&endpoint)
                            .json(&RemoteRequest::Send {
                                lease: lease.clone(),
                                sequence,
                                values,
                            })
                            .send()
                            .await?,
                    )
                    .await?;
                    sequence += 1;
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                Ok(())
            }
            .await;
            let released = client
                .post(&endpoint)
                .json(&RemoteRequest::Release { lease })
                .send()
                .await;
            result?;
            let _: RemoteReply = decode(released?).await?;
            print(&serde_json::json!({"robot": robot, "receiver": receiver, "released": true}))?;
        }
        Command::Operation { id, url } => {
            ensure!(
                id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'),
                "invalid operation identifier"
            );
            let operation: Operation = decode(
                client()?
                    .get(format!(
                        "{}/api/v1/operations/{id}",
                        url.trim_end_matches('/')
                    ))
                    .send()
                    .await?,
            )
            .await?;
            print(&operation)?;
        }
    }
    Ok(())
}

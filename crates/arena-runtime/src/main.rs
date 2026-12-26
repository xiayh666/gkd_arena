use anyhow::{Context, Result};
use clap::Parser;
use std::path::PathBuf;

#[derive(Parser)]
#[command(about = "GKD Arena runtime: validate configuration and expose management status")]
struct Args {
    #[arg(long)]
    config: Option<PathBuf>,
    /// Serve only the hosted editor's local Webots API on loopback.
    #[arg(long, requires="config", conflicts_with_all=["worker_mode","import_authoring","validate"])]
    desktop: bool,
    /// Resolve and validate the saved configuration without opening a listener or starting physics.
    #[arg(long, requires="config", conflicts_with_all=["worker_mode","import_authoring","import_device_models","export_device_models"])]
    validate: bool,
    /// Import a public custom-device-model JSON list into PostgreSQL, then exit.
    #[arg(long, conflicts_with_all = ["config", "worker_mode", "export_device_models"])]
    import_device_models: Option<PathBuf>,
    /// Export active custom device models as public JSON, then exit (refuses overwrite).
    #[arg(long, conflicts_with_all = ["config", "worker_mode"])]
    export_device_models: Option<PathBuf>,
    #[arg(long)]
    state_directory: Option<PathBuf>,
    /// Bootstrap public authoring export into an uninitialized PostgreSQL project.
    #[arg(long, requires = "config")]
    import_authoring: Option<PathBuf>,
    #[arg(long, hide = true, conflicts_with = "config")]
    worker_mode: bool,
    #[arg(long, hide = true, conflicts_with_all = ["config", "worker_mode"])]
    scheduled_program: Option<String>,
    #[arg(long, hide = true, requires = "scheduled_program")]
    scheduling_result: Option<PathBuf>,
    #[arg(last = true, hide = true)]
    program_command: Vec<String>,
    #[arg(long)]
    log_filter: Option<String>,
    #[arg(long, value_enum)]
    log_format: Option<arena_runtime::logging::LogFormat>,
}

fn main() -> std::process::ExitCode {
    let args = Args::parse();
    let filter = args
        .log_filter
        .clone()
        .or_else(|| std::env::var("ARENA_LOG_FILTER").ok())
        .unwrap_or_else(|| "info".into());
    let format =
        args.log_format
            .unwrap_or_else(|| match std::env::var("ARENA_LOG_FORMAT").as_deref() {
                Ok("json") => arena_runtime::logging::LogFormat::Json,
                _ => arena_runtime::logging::LogFormat::Text,
            });
    if let Err(error) = arena_runtime::logging::init(&filter, format) {
        // No subscriber exists yet, so startup diagnostics must use stderr directly.
        eprintln!("{error:#}");
        return std::process::ExitCode::FAILURE;
    }
    match run(args) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(error = %format!("{error:#}"), "runtime terminated with error");
            std::process::ExitCode::FAILURE
        }
    }
}

fn run(args: Args) -> Result<()> {
    if let Some(program) = &args.scheduled_program {
        return arena_robot_runtime::scheduling::exec_program(
            program,
            &args
                .scheduling_result
                .context("missing scheduling result path")?,
            &args.program_command,
        );
    }
    if args.worker_mode {
        return arena_robot_runtime::worker::run();
    }
    if args.import_device_models.is_some() || args.export_device_models.is_some() {
        let url = std::env::var("ARENA_DATABASE_URL")
            .context("ARENA_DATABASE_URL is required for import/export")?;
        let store = arena_runtime::device_models::database_connect(&url)?;
        if let Some(path) = args.import_device_models {
            use std::io::Read;
            let mut bytes = Vec::new();
            std::fs::File::open(path)?
                .take(4 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)?;
            let imported = arena_runtime::device_models::database_import(&store, &bytes)?;
            tracing::info!(imported, "device model import committed");
        }
        if let Some(path) = args.export_device_models {
            use std::{io::Write, os::unix::fs::OpenOptionsExt};
            let models = store
                .list()?
                .into_iter()
                .filter(|m| !m.read_only)
                .map(|m| m.definition)
                .collect::<Vec<_>>();
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path)?;
            file.write_all(&serde_json::to_vec_pretty(&models)?)?;
            file.sync_all()?;
            tracing::info!(models = models.len(), "device model export complete");
        }
        return Ok(());
    }
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?
        .block_on(serve(args))
}

async fn serve(args: Args) -> Result<()> {
    let config_path = args.config.context("--config is required")?;
    let (_, platform) = arena_config::load_platform(&config_path)?;
    let address = if args.desktop {
        let webots = platform
            .webots
            .as_ref()
            .context("desktop requires Webots")?;
        anyhow::ensure!(!webots.headless, "desktop requires Webots window mode");
        (std::net::Ipv4Addr::LOCALHOST, arena_runtime::desktop::PORT).into()
    } else {
        platform.manager_bind
    };
    let mut options = arena_robot_runtime::Options::local()?;
    if let Some(directory) = args.state_directory {
        options.state_directory = directory;
    }
    options.log_filter = args
        .log_filter
        .or_else(|| std::env::var("ARENA_LOG_FILTER").ok())
        .unwrap_or_else(|| "info".into());
    options.log_json = matches!(
        args.log_format,
        Some(arena_runtime::logging::LogFormat::Json)
    ) || (args.log_format.is_none()
        && std::env::var("ARENA_LOG_FORMAT").as_deref() == Ok("json"));
    let storage = match std::env::var("ARENA_DATABASE_URL") {
        Ok(url) => Some(std::sync::Arc::new(
            tokio::task::spawn_blocking(move || {
                arena_runtime::device_models::database_connect(&url)
            })
            .await??,
        )),
        Err(std::env::VarError::NotPresent) => None,
        Err(_) => anyhow::bail!("ARENA_DATABASE_URL must be valid UTF-8"),
    };
    let device_model_storage = if storage.is_some() {
        "postgresql"
    } else {
        "json"
    };
    let import = if let Some(path) = args.import_authoring {
        use std::io::Read;
        let mut bytes = Vec::new();
        std::fs::File::open(path)?
            .take(128 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)?;
        anyhow::ensure!(
            bytes.len() <= 128 * 1024 * 1024,
            "authoring import too large"
        );
        Some(serde_json::from_slice(&bytes)?)
    } else {
        None
    };
    anyhow::ensure!(
        import.is_none() || storage.is_some(),
        "authoring import requires PostgreSQL"
    );
    let operations = tokio::task::spawn_blocking(move || {
        arena_runtime::Operations::open(&config_path, options, storage, import)
    })
    .await??;
    operations.validate_storage()?;
    if args.validate {
        println!("{}", serde_json::to_string_pretty(&operations.status())?);
        return Ok(());
    }
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .context("bind management listener")?;
    tracing::info!(address = %listener.local_addr()?, device_model_storage, "management service listening");
    let app = if args.desktop {
        arena_runtime::desktop::router(operations.clone(), address.port())
    } else {
        arena_runtime::router(operations.clone())
    };
    let result = axum::serve(listener, app)
        .with_graceful_shutdown({
            let operations = operations.clone();
            async move {
                shutdown().await;
                operations.begin_shutdown();
            }
        })
        .await;
    operations.shutdown().await?;
    result.context("serve management API")
}

async fn shutdown() {
    #[cfg(unix)]
    {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut terminate) => tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = terminate.recv() => {},
            },
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

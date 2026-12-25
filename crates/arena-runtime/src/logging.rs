//! Executable-owned logging. stdout remains reserved for results / Worker JSON protocol.
use anyhow::{Context, Result};
use clap::ValueEnum;
use tracing_subscriber::{EnvFilter, fmt, prelude::*};

#[derive(Debug, Clone, Copy, Default, ValueEnum)]
pub enum LogFormat {
    #[default]
    Text,
    Json,
}

pub fn init(filter: &str, format: LogFormat) -> Result<()> {
    let filter = EnvFilter::try_new(filter).context("invalid log filter")?;
    let base = tracing_subscriber::registry().with(filter);
    match format {
        LogFormat::Text => base
            .with(fmt::layer().with_ansi(false).with_writer(std::io::stderr))
            .try_init(),
        LogFormat::Json => base
            .with(fmt::layer().json().with_writer(std::io::stderr))
            .try_init(),
    }
    .map_err(|error| anyhow::anyhow!("initialize tracing subscriber: {error}"))
}

//! Initialize a new public project without starting physics or changing existing projects.
use anyhow::{Context, Result, ensure};
use std::{path::PathBuf, sync::Arc};
fn main() -> Result<()> {
    let path = PathBuf::from(
        std::env::args()
            .nth(1)
            .context("usage: register_project CONFIG.json")?,
    );
    let config = arena_config::load(path)?;
    let db = Arc::new(arena_storage::Postgres::connect(
        &std::env::var("ARENA_DATABASE_URL").context("use tools/database/local.py run")?,
        &[],
    )?);
    let source = config
        .platform
        .project
        .as_ref()
        .context("bootstrap project required")?;
    let project: arena_config::Project = serde_json::from_slice(&std::fs::read(
        config.source_path.parent().unwrap().join(source),
    )?)?;
    ensure!(
        !db.authoring_ready(&project.id)?,
        "project already initialized; refusing to overwrite"
    );
    let state = std::env::temp_dir().join(format!("arena-register-project-{}", std::process::id()));
    let store = arena_runtime::project::ProjectStore::with_database(&config, &state, db, None)?;
    println!(
        "initialized project {} with scene {}",
        project.id,
        store.initial(&config.scene.id).0
    );
    Ok(())
}

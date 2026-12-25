//! Save an explicit new scene revision aligned to the current public model snapshots.
use anyhow::{Context, Result};
use std::{path::PathBuf, sync::Arc};
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    anyhow::ensure!(
        args.len() == 4 || args.len() == 5,
        "usage: align_scene_models DEPLOYMENT.json PROJECT SCENE [OLD_TEMPLATE=NEW_TEMPLATE]"
    );
    let (source, mut platform) = arena_config::load_platform(PathBuf::from(&args[1]))?;
    platform
        .catalog
        .as_mut()
        .context("database deployment required")?
        .project = args[2].clone();
    let db = Arc::new(arena_storage::Postgres::connect(
        &std::env::var("ARENA_DATABASE_URL").context("use tools/database/local.py run")?,
        &[],
    )?);
    let store = arena_runtime::project::ProjectStore::open_database(
        &source,
        platform,
        &std::env::temp_dir().join(format!("arena-align-models-{}", std::process::id())),
        db,
    )?;
    let templates = store.workspace()?.templates;
    let mut doc = store.document(&args[3])?;
    let replacement = args
        .get(4)
        .map(|value| {
            value
                .split_once('=')
                .context("expected OLD_TEMPLATE=NEW_TEMPLATE")
        })
        .transpose()?;
    for robot in &mut doc.document.robots {
        if let Some((old, new)) = replacement
            && robot.template == old
        {
            robot.template = new.into();
        }

        robot.model_revision = templates
            .iter()
            .find(|t| t.key == robot.template)
            .context("unknown template")?
            .model_revision
            .clone();
    }
    let saved = store.save(
        &doc.key,
        arena_runtime::project::Save {
            revision: Some(doc.revision),
            document: doc.document,
        },
    )?;
    println!(
        "saved project {} scene {} revision {}",
        args[2], saved.key, saved.revision
    );
    Ok(())
}

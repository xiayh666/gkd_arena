//! Editable motor profiles. Protocol implementations and built-in profiles remain immutable.
use anyhow::{Result, ensure};
use arena_devices::{ModelDefinition, Registry};
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub definition: ModelDefinition,
    pub revision: String,
    pub read_only: bool,
}
#[derive(Serialize)]
pub struct Document {
    pub models: Vec<Entry>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    pub revision: Option<String>,
    pub definition: ModelDefinition,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Delete {
    pub revision: String,
}
pub(crate) fn revision(model: &ModelDefinition) -> String {
    let bytes = serde_json::to_vec(model).unwrap();
    format!(
        "{:016x}",
        bytes
            .iter()
            .fold(14695981039346656037u64, |h, b| (h ^ u64::from(*b))
                .wrapping_mul(1099511628211))
    )
}
fn path(directory: &Path) -> PathBuf {
    directory.join("device-models.json")
}
fn custom(directory: &Path) -> Result<Vec<ModelDefinition>> {
    match std::fs::read(path(directory)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}
fn builtin(name: &str) -> bool {
    arena_devices::builtin_models()
        .iter()
        .any(|m| m.name == name)
}
pub fn validate(model: &ModelDefinition) -> Result<()> {
    ensure!(
        !model.name.is_empty()
            && model.name.len() <= 64
            && model
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)),
        "invalid device model name"
    );
    ensure!(
        model.parameter_source.len() <= 4096
            && serde_json::to_vec(&model.parameters)?.len() <= 16384,
        "device parameters too large"
    );
    let mut registry = Registry::builtins()?;
    registry.register_model(model.clone())?;
    let probe_id = model
        .parameters
        .get("max_id")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(1);
    let config: arena_devices::HardwareConfig = serde_json::from_value(
        serde_json::json!({"schema_version":1,"joints":["probe"],"motors":[{"name":"probe","model":model.name,"bus":"can0","id":probe_id,"joint":"probe","protocol_config":arena_devices::profiles::profile_validation_options(&model.protocol)}],"command_timeout_ms":100,"sample_timeout_ms":100}),
    )?;
    config.validate_with_registry(&registry)?;
    Ok(())
}
pub fn document(directory: &Path) -> Result<Document> {
    let models = arena_devices::builtin_models()
        .into_iter()
        .map(|definition| Entry {
            revision: revision(&definition),
            definition,
            read_only: true,
        })
        .chain(custom(directory)?.into_iter().map(|definition| Entry {
            revision: revision(&definition),
            definition,
            read_only: false,
        }))
        .collect();
    Ok(Document { models })
}
fn persist(directory: &Path, models: &[ModelDefinition]) -> Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory)?;
    let target = path(directory);
    let temporary = directory.join(format!(
        "models-{}.pending",
        arena_robot_runtime::generation()
    ));
    let result = (|| -> Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)?;
        file.write_all(&serde_json::to_vec_pretty(models)?)?;
        file.sync_all()?;
        std::fs::rename(&temporary, target)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}
pub fn save(directory: &Path, name: &str, request: Save) -> Result<Entry> {
    ensure!(!builtin(name), "built-in device model is read-only");
    ensure!(
        request.definition.name == name,
        "device model name does not match path"
    );
    validate(&request.definition)?;
    let mut models = custom(directory)?;
    let current = models.iter().find(|m| m.name == name);
    ensure!(
        current.map(revision) == request.revision,
        "revision conflict: reload device model"
    );
    ensure!(
        current.is_some() || models.len() < 128,
        "too many custom device models"
    );
    models.retain(|m| m.name != name);
    models.push(request.definition.clone());
    persist(directory, &models)?;
    Ok(Entry {
        revision: revision(&request.definition),
        definition: request.definition,
        read_only: false,
    })
}
pub fn delete(directory: &Path, name: &str, request: Delete) -> Result<()> {
    ensure!(!builtin(name), "built-in device model is read-only");
    let mut models = custom(directory)?;
    let current = models
        .iter()
        .find(|m| m.name == name)
        .ok_or_else(|| anyhow::anyhow!("unknown device model"))?;
    ensure!(
        revision(current) == request.revision,
        "revision conflict: reload device model"
    );
    models.retain(|m| m.name != name);
    persist(directory, &models)
}

/// Resolve the same DTO/revision contract through PostgreSQL instead of JSON.
pub fn database_document(store: &arena_storage::Postgres) -> Result<Document> {
    Ok(Document {
        models: store
            .list()?
            .into_iter()
            .map(|m| Entry {
                definition: m.definition,
                revision: m.revision,
                read_only: m.read_only,
            })
            .collect(),
    })
}
pub fn database_save(store: &arena_storage::Postgres, name: &str, request: Save) -> Result<Entry> {
    ensure!(
        request.definition.name == name,
        "device model name does not match path"
    );
    ensure!(!builtin(name), "built-in device model is read-only");
    validate(&request.definition)?;
    let revision = revision(&request.definition);
    store.save(&request.definition, request.revision.as_deref(), &revision)?;
    Ok(Entry {
        definition: request.definition,
        revision,
        read_only: false,
    })
}
pub fn database_connect(url: &str) -> Result<arena_storage::Postgres> {
    let builtins = arena_devices::builtin_models()
        .into_iter()
        .map(|m| {
            let r = revision(&m);
            (m, r)
        })
        .collect::<Vec<_>>();
    arena_storage::Postgres::connect(url, &builtins)
}
/// Accept only the public custom-model list; validate the entire input before writing.
pub fn database_import(store: &arena_storage::Postgres, bytes: &[u8]) -> Result<usize> {
    ensure!(
        bytes.len() <= 4 * 1024 * 1024,
        "device model import too large"
    );
    let models: Vec<ModelDefinition> = serde_json::from_slice(bytes)?;
    ensure!(models.len() <= 128, "too many custom device models");
    let mut names = std::collections::BTreeSet::new();
    let mut entries = Vec::new();
    for model in models {
        ensure!(
            !builtin(&model.name),
            "import must contain custom models only"
        );
        ensure!(
            names.insert(model.name.clone()),
            "duplicate device model name in import"
        );
        validate(&model)?;
        let r = revision(&model);
        entries.push((model, r));
    }
    store.import(&entries)
}

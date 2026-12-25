//! Public program overrides. Source commands and environment values never enter this contract.
use anyhow::{Context, Result, ensure};
use arena_config::{Execution, Program, ProgramPurpose, RestartPolicy, RobotDefinition};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    hash::{Hash, Hasher},
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLaunch {
    pub executable: PathBuf,
    pub configuration: Option<PathBuf>,
    #[serde(default)]
    pub arguments: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<arena_config::ReadOnlyMount>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_launch: Option<NativeLaunch>,
    pub id: String,
    #[serde(default)]
    pub purpose: ProgramPurpose,
    #[serde(default)]
    pub execution: Execution,
    /// None preserves the source executable without exposing it.
    pub command: Option<Vec<String>>,
    #[serde(default)]
    pub interfaces: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub critical: bool,
    #[serde(default)]
    pub restart: RestartPolicy,
    pub ready_file: Option<PathBuf>,
    pub startup_timeout_ms: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    pub revision: String,
    pub programs: Vec<Spec>,
}
#[derive(Debug, Serialize)]
pub struct Document {
    pub revision: String,
    pub programs: Vec<Spec>,
}
pub(crate) fn revision(programs: &[Spec]) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_vec(programs).unwrap().hash(&mut hash);
    format!("{:016x}", hash.finish())
}
pub fn source_specs(base: &RobotDefinition) -> Vec<Spec> {
    base.programs
        .iter()
        .map(|p| Spec {
            files: None,
            native_launch: None,
            id: p.id.clone(),
            purpose: p.purpose.clone(),
            execution: p.execution.clone(),
            command: None,
            interfaces: p.interfaces.clone(),
            depends_on: p.depends_on.clone(),
            critical: p.critical,
            restart: p.restart.clone(),
            ready_file: p.ready_file.clone(),
            startup_timeout_ms: p.startup_timeout_ms,
        })
        .collect()
}
fn path(directory: &Path, key: &str) -> PathBuf {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut hash);
    directory
        .join("programs")
        .join(format!("{:016x}.json", hash.finish()))
}
pub fn document(directory: &Path, key: &str, base: &RobotDefinition) -> Result<Document> {
    let programs = match std::fs::read(path(directory, key)) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => source_specs(base),
        Err(e) => return Err(e.into()),
    };
    Ok(Document {
        revision: revision(&programs),
        programs,
    })
}
pub fn apply(base: &RobotDefinition, specs: &[Spec]) -> Result<Vec<Program>> {
    let mut result = base.clone();
    result.programs = specs
        .iter()
        .map(|s| {
            let existing = base.programs.iter().find(|p| p.id == s.id);
            let mut command = s
                .command
                .clone()
                .or_else(|| existing.map(|p| p.command.clone()))
                .or_else(|| s.native_launch.as_ref().map(|_| Vec::new()))
                .context("new program requires an executable")?;
            let mut files = s
                .files
                .clone()
                .unwrap_or_else(|| existing.map(|p| p.files.clone()).unwrap_or_default());
            if let Some(launch) = &s.native_launch {
                ensure!(
                    matches!(s.execution, Execution::Native),
                    "native files require native execution"
                );
                ensure!(
                    launch.executable.is_absolute() && launch.executable.is_file(),
                    "executable must be an existing absolute file"
                );
                use std::os::unix::fs::PermissionsExt;
                ensure!(
                    std::fs::metadata(&launch.executable)?.permissions().mode() & 0o111 != 0,
                    "program file is not executable"
                );
                let target = format!("/opt/robot/programs/{}/executable", s.id);
                files = vec![arena_config::ReadOnlyMount {
                    source: launch.executable.clone(),
                    target: target.clone().into(),
                }];
                command = vec![target];
                if let Some(configuration) = &launch.configuration {
                    ensure!(
                        configuration.is_absolute() && configuration.is_file(),
                        "configuration must be an existing absolute file"
                    );
                    let target = format!("/opt/robot/programs/{}/config.json", s.id);
                    files.push(arena_config::ReadOnlyMount {
                        source: configuration.clone(),
                        target: target.clone().into(),
                    });
                    command.extend(["--config".into(), target]);
                }
                command.extend(launch.arguments.clone());
            }
            Ok(Program {
                files,
                id: s.id.clone(),
                purpose: s.purpose.clone(),
                execution: s.execution.clone(),
                interfaces: s.interfaces.clone(),
                command,
                depends_on: s.depends_on.clone(),
                critical: s.critical,
                restart: s.restart.clone(),
                environment: existing.map(|p| p.environment.clone()).unwrap_or_default(),
                ready_file: s.ready_file.clone(),
                startup_timeout_ms: s.startup_timeout_ms,
            })
        })
        .collect::<Result<_>>()?;
    // A display-only definition may have no programs, but runnable definitions retain their requirement.
    if result.programs.is_empty() && base.programs.is_empty() {
        return Ok(Vec::new());
    }
    result.validate()?;
    Ok(result.programs)
}
pub fn save(
    directory: &Path,
    key: &str,
    base: &RobotDefinition,
    request: Save,
) -> Result<Document> {
    ensure!(
        document(directory, key, base)?.revision == request.revision,
        "revision conflict: reload program configuration"
    );
    apply(base, &request.programs)?;
    let path = path(directory, key);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path.parent().unwrap())?;
    let temporary = path.with_extension(format!("{}.pending", arena_robot_runtime::generation()));
    let result = (|| -> Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)?;
        file.write_all(&serde_json::to_vec_pretty(&request.programs)?)?;
        file.sync_all()?;
        std::fs::rename(&temporary, &path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result?;
    document(directory, key, base)
}
pub fn overrides(
    directory: &Path,
    sources: &BTreeMap<String, RobotDefinition>,
) -> Result<BTreeMap<String, Vec<Program>>> {
    sources
        .iter()
        .map(|(key, base)| {
            Ok((
                key.clone(),
                apply(base, &document(directory, key, base)?.programs)?,
            ))
        })
        .collect()
}

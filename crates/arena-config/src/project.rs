//! Portable project references and machine-local library bindings. No runtime side effects.
use super::*;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RobotDependency {
    pub library: String,
    pub robot: String,
    pub version: String,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub config_version: u32,
    pub id: String,
    pub scenes: BTreeMap<String, PathBuf>,
    pub active_scene: String,
    pub robots: BTreeMap<String, RobotDependency>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Library {
    pub config_version: u32,
    pub id: String,
    pub robots: Vec<LibraryRobot>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LibraryRobot {
    pub robot: String,
    pub version: String,
    pub definition: PathBuf,
}

pub(super) fn resolve_selected(
    platform: &Platform,
    base: &Path,
    selected: Option<&str>,
) -> Result<(PathBuf, BTreeMap<String, PathBuf>)> {
    let Some(project_path) = &platform.project else {
        ensure!(
            platform.libraries.is_empty(),
            "library bindings require a project"
        );
        return Ok((relative_file(base, &platform.scene)?, BTreeMap::new()));
    };
    ensure!(
        platform.scene.as_os_str().is_empty(),
        "choose project or legacy scene, not both"
    );
    let project_path = relative_file(base, project_path)?;
    let project: Project = read(&project_path)?;
    version(project.config_version, "project")?;
    name(&project.id, "project")?;
    ensure!(!project.scenes.is_empty(), "project must declare scenes");
    for id in project.scenes.keys() {
        name(id, "scene reference")?;
    }
    let scene = relative_file(
        project_path.parent().unwrap(),
        project
            .scenes
            .get(selected.unwrap_or(&project.active_scene))
            .context("active_scene is not declared in project")?,
    )?;
    let mut bindings = BTreeMap::new();
    for (id, path) in &platform.libraries {
        name(id, "library binding")?;
        let path = relative_file(base, path)?;
        let library: Library = read(&path)?;
        version(library.config_version, "library")?;
        ensure!(library.id == *id, "library binding identity mismatch");
        let mut entries = BTreeSet::new();
        for entry in &library.robots {
            name(&entry.robot, "library robot")?;
            robot_version(&entry.version)?;
            ensure!(
                entries.insert((&entry.robot, &entry.version)),
                "duplicate robot version in library"
            );
        }
        bindings.insert(id, (path, library));
    }
    let mut resolved = BTreeMap::new();
    for (alias, dependency) in &project.robots {
        name(alias, "robot reference")?;
        robot_version(&dependency.version)?;
        let (manifest, library) = bindings
            .get(&dependency.library)
            .context("project library has no local binding")?;
        let entry = library
            .robots
            .iter()
            .find(|entry| entry.robot == dependency.robot && entry.version == dependency.version)
            .context("pinned robot version is not installed in local library")?;
        let path = relative_file(manifest.parent().unwrap(), &entry.definition)?;
        let definition: RobotDefinition = read(&path)?;
        ensure!(
            definition.id == entry.robot && definition.version.as_ref() == Some(&entry.version),
            "library entry does not match robot definition identity/version"
        );
        resolved.insert(alias.clone(), path);
    }
    Ok((scene, resolved))
}

pub(super) fn select_programs(
    instance: &RobotInstance,
    definition: &mut RobotDefinition,
) -> Result<()> {
    let available: BTreeSet<_> = definition.programs.iter().map(|p| p.id.clone()).collect();
    if let Some(selected) = &instance.programs {
        ensure!(!selected.is_empty(), "program selection cannot be empty");
        let mut ids: BTreeSet<_> = selected.iter().cloned().collect();
        ensure!(
            ids.len() == selected.len() && ids.is_subset(&available),
            "duplicate or unknown selected program"
        );
        loop {
            let count = ids.len();
            for p in &definition.programs {
                if ids.contains(&p.id) {
                    ids.extend(p.depends_on.iter().cloned());
                }
            }
            if ids.len() == count {
                break;
            }
        }
        definition.programs.retain(|p| ids.contains(&p.id));
    }
    for (id, values) in &instance.program_environment {
        let program = definition
            .programs
            .iter_mut()
            .find(|p| p.id == *id)
            .context("environment targets an unselected program")?;
        program.environment.extend(values.clone());
    }
    definition.validate()
}

pub(super) fn robot_version(value: &str) -> Result<()> {
    let parts: Vec<_> = value.split('.').collect();
    ensure!(
        parts.len() == 3
            && parts.iter().all(|part| !part.is_empty()
                && part.bytes().all(|b| b.is_ascii_digit())
                && part.parse::<u32>().is_ok()
                && (part.len() == 1 || !part.starts_with('0'))),
        "robot version must be an exact major.minor.patch version"
    );
    Ok(())
}

//! Build the editor from database identities, without opening legacy directory/scene manifests.
use super::*;
use std::sync::Arc;

impl ProjectStore {
    // Bootstrap dependencies even when no instance of that alias exists in any source scene.
    pub(super) fn import_declared_dependencies(&mut self, config: &LoadedPlatform) -> Result<()> {
        let Some(path) = &config.platform.project else {
            return Ok(());
        };
        let project: Project =
            serde_json::from_slice(&std::fs::read(self.source.parent().unwrap().join(path))?)?;
        for alias in project.robots.keys() {
            if self.templates.contains_key(alias) {
                continue;
            }
            let mut scene = config.scene.clone();
            scene.robots = vec![RobotInstance {
                id: alias.clone(),
                robot: Some(alias.clone()),
                definition: PathBuf::new(),
                programs: None,
                program_environment: BTreeMap::new(),
                translation_m: [0.; 3],
                yaw_rad: 0.,
                roll_rad: 0.,
                pitch_rad: 0.,
                scale: [1.; 3],
            }];
            let loaded = arena_config::load_scene(&self.source, None, Some(scene))?;
            let robot = &loaded.robots[0];
            let key = arena_config::definition_key(
                &robot.definition.id,
                robot.definition.version.as_deref(),
            );
            if !self.program_sources.contains_key(&key) {
                self.definitions
                    .extend(crate::catalog::Catalog::from_config(&loaded).robots);
                self.program_sources
                    .insert(key.clone(), robot.source_definition.clone());
                self.prototypes.insert(key, robot.prototype.clone());
            }
            self.templates.insert(
                alias.clone(),
                (
                    robot.instance.clone(),
                    Template {
                        key: alias.clone(),
                        variant_id: "default".into(),
                        is_current: true,
                        variant_name: "默认配置".into(),
                        visual: crate::model_preview::visual(&robot.prototype)?,
                        model_revision: crate::model_preview::revision(&robot.prototype)?,
                        definition_id: robot.definition.id.clone(),
                        version: robot.definition.version.clone(),
                        motors: crate::catalog::motors(&robot.definition),
                        programs: robot
                            .definition
                            .programs
                            .iter()
                            .map(|p| p.id.clone())
                            .collect(),
                    },
                ),
            );
        }
        for (library, path) in &config.platform.libraries {
            let manifest_path = self.source.parent().unwrap().join(path).canonicalize()?;
            let manifest: arena_config::Library =
                serde_json::from_slice(&std::fs::read(&manifest_path)?)?;
            ensure!(manifest.id == *library, "library identity mismatch");
            for entry in manifest.robots {
                let key = arena_config::definition_key(&entry.robot, Some(&entry.version));
                if let Some(previous) = self
                    .bootstrap_libraries
                    .insert(key.clone(), library.clone())
                {
                    ensure!(
                        previous == *library,
                        "ambiguous robot version across libraries"
                    );
                }
                if self.program_sources.contains_key(&key) {
                    continue;
                }
                let path = manifest_path
                    .parent()
                    .unwrap()
                    .join(entry.definition)
                    .canonicalize()?;
                let mut platform = config.platform.clone();
                platform.project = None;
                platform.scene = PathBuf::new();
                platform.libraries.clear();
                platform.catalog = Some(arena_config::CatalogDeployment {
                    project: self.id.clone(),
                    robots: BTreeMap::new(),
                    worlds: BTreeMap::new(),
                    environment: BTreeMap::new(),
                });
                let mut scene = config.scene.clone();
                scene.robots = vec![RobotInstance {
                    id: "library-preview".into(),
                    robot: Some("library-preview".into()),
                    definition: PathBuf::new(),
                    programs: None,
                    program_environment: BTreeMap::new(),
                    translation_m: [0.; 3],
                    yaw_rad: 0.,
                    roll_rad: 0.,
                    pitch_rad: 0.,
                    scale: [1.; 3],
                }];
                let loaded = arena_config::load_bound_scene(
                    &self.source,
                    platform,
                    scene,
                    BTreeMap::from([("library-preview".into(), path)]),
                    &BTreeMap::new(),
                    &BTreeMap::new(),
                )?;
                let robot = &loaded.robots[0];
                ensure!(
                    robot.definition.id == entry.robot
                        && robot.definition.version.as_deref() == Some(&entry.version),
                    "library entry identity mismatch"
                );
                self.definitions.extend(
                    crate::catalog::Catalog::from_config(&loaded)
                        .robots
                        .into_iter()
                        .filter(|d| {
                            d.definition_id == entry.robot
                                && d.version.as_deref() == Some(&entry.version)
                        }),
                );
                self.program_sources
                    .insert(key.clone(), robot.source_definition.clone());
                self.prototypes.insert(key, robot.prototype.clone());
            }
        }
        Ok(())
    }
    pub(crate) fn sibling_project(&self, id: &str) -> Result<Self> {
        ensure!(valid(id), "invalid project identity");
        let mut platform = self
            .database_platform
            .clone()
            .context("project switching requires a database deployment")?;
        platform
            .catalog
            .as_mut()
            .context("database catalog selector missing")?
            .project = id.into();
        Self::open_deployment(
            &self.source,
            platform,
            self.directory
                .parent()
                .context("project state directory missing")?,
            self.database
                .clone()
                .context("project switching requires PostgreSQL")?,
            Some(self),
        )
    }
    pub fn open_database(
        source: &Path,
        platform: arena_config::Platform,
        state: &Path,
        db: Arc<arena_storage::Postgres>,
    ) -> Result<Self> {
        Self::open_deployment(source, platform, state, db, None)
    }

    fn open_deployment(
        source: &Path,
        platform: arena_config::Platform,
        state: &Path,
        db: Arc<arena_storage::Postgres>,
        sibling: Option<&Self>,
    ) -> Result<Self> {
        let deployment = platform
            .catalog
            .as_ref()
            .context("database catalog selector missing")?;
        let directory = db.project_directory(&deployment.project)?;
        let active = directory
            .active_scene
            .clone()
            .context("database project has no active scene")?;
        ensure!(
            directory.scenes.contains(&active),
            "database active scene is unavailable"
        );
        let mut store = Self {
            database: Some(db.clone()),
            database_versions: BTreeMap::new(),
            database_assets: Default::default(),
            registered_geometry: BTreeMap::new(),
            bootstrap_libraries: BTreeMap::new(),
            definitions: Vec::new(),
            source: source.to_owned(),
            program_sources: BTreeMap::new(),
            prototypes: BTreeMap::new(),
            directory: state.join("editor"),
            id: directory.id,
            sources: BTreeMap::new(),
            templates: BTreeMap::new(),
            database_platform: Some(platform.clone()),
            database_references: BTreeMap::new(),
            database_active: Some(active),
        };
        let mut dependencies = directory.dependencies;
        for version in directory.versions {
            if !dependencies
                .iter()
                .any(|d| d.version_id == version.version_id)
            {
                dependencies.push(version);
            }
        }
        // Legacy aliases are project references; resource visibility is global.
        // Add a template for every shared version without changing existing aliases.
        let mut aliases = dependencies
            .iter()
            .filter(|d| !d.alias.is_empty())
            .map(|d| d.alias.clone())
            .collect::<std::collections::BTreeSet<_>>();
        for dep in &mut dependencies {
            if dep.alias.is_empty() {
                // A saved scene key must survive removal of another version.
                let mut alias = format!("{}-{}", dep.robot, dep.version.replace('.', "_"));
                if dep.version.is_empty() {
                    alias = dep.robot.clone();
                }
                let base = alias.clone();
                let mut suffix = 2;
                while aliases.contains(&alias) {
                    alias = format!("{base}-{suffix}");
                    suffix += 1;
                }
                aliases.insert(alias.clone());
                dep.alias = alias;
            }
        }
        for dep in dependencies {
            if db.robot_model_pending(dep.version_id)? {
                let key = arena_config::definition_key(&dep.robot, Some(&dep.version));
                store.database_versions.insert(key.clone(), dep.version_id);
                let snapshot = db
                    .proto_snapshot(dep.version_id, "default", None)?
                    .context("missing robot draft")?;
                if let Some(model) = snapshot["visual"]["installed_model"].as_str() {
                    let (prototype, definition) =
                        super::robot_directory::draft(&dep.robot, &dep.version, model)?;
                    store.prototypes.insert(key.clone(), prototype);
                    store.program_sources.insert(key, definition);
                    store.definitions.push(serde_json::from_value(
                        db.robot_definition(dep.version_id)?,
                    )?);
                    continue;
                }
                let resource_dir = store
                    .directory
                    .join("blank-robots")
                    .join(&dep.robot)
                    .join(&dep.version);
                std::fs::create_dir_all(&resource_dir)?;
                let prototype = resource_dir.join("EmptyRobot.proto");
                std::fs::write(&prototype, super::robot_directory::EMPTY_PROTO)?;
                let definition: arena_config::RobotDefinition = serde_json::from_value(
                    serde_json::json!({"config_version":1,"id":dep.robot,"version":dep.version,"model":{"prototype":prototype},"programs":[]}),
                )?;
                store.prototypes.insert(key.clone(), prototype);
                store.program_sources.insert(key, definition);
                store.definitions.push(serde_json::from_value(
                    db.robot_definition(dep.version_id)?,
                )?);
                // Missing geometry/physics is an authoring state, never a runnable scene template.
                continue;
            }
            let (source_library, source_robot, source_version) =
                db.deployment_identity(dep.version_id)?;
            let binding = format!(
                "{}/{}:{}",
                source_library,
                source_robot,
                if source_version.is_empty() {
                    "unversioned"
                } else {
                    &source_version
                }
            );
            let definition_path =
                source
                    .parent()
                    .unwrap()
                    .join(deployment.robots.get(&binding).with_context(|| {
                        format!("robot deployment binding missing for {binding}")
                    })?)
                    .canonicalize()?;
            let mut definition: arena_config::RobotDefinition =
                serde_json::from_slice(&std::fs::read(&definition_path)?)?;
            for mount in &mut definition.read_only_mounts {
                ensure!(
                    !mount.source.as_os_str().is_empty(),
                    "empty deployment mount source"
                );
                mount.source = definition_path
                    .parent()
                    .unwrap()
                    .join(&mount.source)
                    .canonicalize()
                    .context("resolve deployment mount source")?;
            }
            ensure!(
                definition.id == source_robot
                    && definition.version.as_deref().unwrap_or("") == source_version,
                "deployment robot identity differs from database version"
            );
            definition.id = dep.robot.clone();
            definition.version = if dep.version.is_empty() {
                None
            } else {
                Some(dep.version.clone())
            };
            let key = arena_config::definition_key(&dep.robot, definition.version.as_deref());
            if let Some(previous) = store.database_versions.insert(key.clone(), dep.version_id) {
                ensure!(
                    previous == dep.version_id,
                    "ambiguous robot version across libraries"
                );
            }
            let prototype = definition_path
                .parent()
                .unwrap()
                .join(&definition.model.prototype)
                .canonicalize()?;
            let snapshot: crate::variants::Variant = serde_json::from_value(
                db.proto_snapshot(dep.version_id, "default", None)?
                    .context("database default PROTO missing")?,
            )?;
            let public: crate::catalog::RobotDefinition =
                serde_json::from_value(db.robot_definition(dep.version_id)?)?;
            let motors = public.motors.clone();
            if !store.program_sources.contains_key(&key) {
                store.definitions.push(public);
            }
            store.prototypes.insert(key.clone(), prototype);
            store.program_sources.insert(key, definition);
            if dep.alias.is_empty() {
                continue;
            }
            store
                .database_references
                .insert(dep.alias.clone(), definition_path);
            store.templates.insert(
                dep.alias.clone(),
                (
                    RobotInstance {
                        id: dep.alias.clone(),
                        robot: Some(dep.alias.clone()),
                        definition: PathBuf::new(),
                        programs: None,
                        program_environment: BTreeMap::new(),
                        translation_m: [0.; 3],
                        yaw_rad: 0.,
                        roll_rad: 0.,
                        pitch_rad: 0.,
                        scale: [1.; 3],
                    },
                    Template {
                        key: dep.alias,
                        variant_id: "default".into(),
                        is_current: true,
                        variant_name: snapshot.spec.name,
                        visual: snapshot.visual,
                        model_revision: Some(snapshot.revision),
                        definition_id: dep.robot,
                        version: if dep.version.is_empty() {
                            None
                        } else {
                            Some(dep.version)
                        },
                        programs: Vec::new(),
                        motors,
                    },
                ),
            );
        }
        // Worlds are resource bindings, not scene documents or a source of scene instances/poses.
        for (key, path) in &deployment.worlds {
            ensure!(valid(key), "invalid world binding key");
            store.sources.insert(
                key.clone(),
                Source {
                    selection: None,
                    scene: Scene {
                        ground_rolling_resistance: None,
                        ground_friction: None,
                        config_version: 1,
                        id: key.clone(),
                        robots: Vec::new(),
                        objects: Vec::new(),
                        world: Some(source.parent().unwrap().join(path).canonicalize()?),
                    },
                },
            );
        }
        for key in directory.scenes {
            store.sources.entry(key.clone()).or_insert(Source {
                selection: None,
                scene: Scene {
                    ground_rolling_resistance: None,
                    ground_friction: None,
                    config_version: 1,
                    id: key,
                    robots: Vec::new(),
                    objects: Vec::new(),
                    world: None,
                },
            });
        }
        for template in store.templates.values_mut() {
            let key = arena_config::definition_key(
                &template.1.definition_id,
                template.1.version.as_deref(),
            );
            template.1.programs = db
                .version_programs(store.database_versions[&key])?
                .context("version programs missing")?
                .1
                .iter()
                .filter_map(|p| p["id"].as_str().map(str::to_owned))
                .collect();
        }
        store.verify_registered_geometry(sibling)?;
        Ok(store)
    }
}

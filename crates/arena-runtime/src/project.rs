//! Saved scene drafts are portable public data, separate from live runtime ownership.
use anyhow::{Context, Result, ensure};
use arena_config::{LoadedPlatform, Project, RobotInstance, Scene, transform};
use serde::{Deserialize, Serialize};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::{
    collections::BTreeMap,
    hash::{Hash, Hasher},
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Instance {
    pub id: String,
    pub template: String,
    #[serde(default)]
    pub model_revision: Option<String>,
    pub translation_m: [f64; 3],
    pub yaw_rad: f64,
    #[serde(default, skip_serializing_if = "transform::is_zero")]
    pub roll_rad: f64,
    #[serde(default, skip_serializing_if = "transform::is_zero")]
    pub pitch_rad: f64,
    #[serde(
        default = "transform::unit_scale",
        skip_serializing_if = "transform::is_unit_scale"
    )]
    pub scale: [f64; 3],
    pub programs: Option<Vec<String>>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Document {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ground_rolling_resistance: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ground_friction: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub objects: Vec<arena_config::SceneObject>,
    pub id: String,
    #[serde(default)]
    pub world: Option<World>,
    pub robots: Vec<Instance>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct World {
    pub key: String,
    pub fingerprint: String,
    pub mesh_url: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    world_text: String,
    mesh: PathBuf,
    mesh_fingerprint: String,
    url: String,
    #[serde(default)]
    collision: Option<CollisionPreview>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CollisionPreview {
    mesh: PathBuf,
    mesh_fingerprint: String,
}
fn fingerprint(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(14695981039346656037u64, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(1099511628211)
    });
    format!("{hash:016x}")
}
fn world(key: &str, scene: &Scene) -> Result<Option<World>> {
    let Some(path) = &scene.world else {
        return Ok(None);
    };
    let bytes = std::fs::read(path)?;
    let sidecar = path.with_extension("preview.json");
    let mut content = bytes.clone();
    let mesh_url = if sidecar.exists() {
        let preview: Preview = serde_json::from_slice(&std::fs::read(sidecar)?)?;
        ensure!(
            preview.world_text.as_bytes() == bytes,
            "world changed: rebuild its preview before running"
        );
        let mesh = std::fs::read(path.parent().unwrap().join(preview.mesh))?;
        ensure!(
            fingerprint(&mesh) == preview.mesh_fingerprint,
            "world mesh changed: rebuild its preview before running"
        );
        content.extend(mesh);
        if let Some(collision) = preview.collision {
            let bytes = std::fs::read(path.parent().unwrap().join(collision.mesh))?;
            ensure!(
                fingerprint(&bytes) == collision.mesh_fingerprint,
                "world collision mesh changed: rebuild its preview before running"
            );
            content.extend(bytes);
        }
        Some(preview.url)
    } else {
        None
    };
    Ok(Some(World {
        key: key.into(),
        fingerprint: fingerprint(&content),
        mesh_url,
    }))
}
#[derive(Debug, Serialize)]
pub struct SceneDocument {
    pub key: String,
    pub revision: String,
    pub document: Document,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    pub revision: Option<String>,
    pub document: Document,
}
#[derive(Clone, Debug, Serialize)]
pub struct Template {
    pub key: String,
    pub variant_id: String,
    pub is_current: bool,
    pub variant_name: String,
    pub visual: Option<serde_json::Value>,
    pub model_revision: Option<String>,
    pub definition_id: String,
    pub version: Option<String>,
    pub programs: Vec<String>,
    pub motors: Vec<crate::catalog::Motor>,
}
#[derive(Debug, Serialize)]
pub struct Summary {
    pub key: String,
    pub id: String,
    pub robot_count: usize,
    pub revision: String,
}
#[derive(Debug, Serialize)]
pub struct Workspace {
    pub loaded_scene: String,
    pub loaded_revision: String,
    pub id: String,
    pub scenes: Vec<Summary>,
    pub templates: Vec<Template>,
}
struct Source {
    selection: Option<String>,
    scene: Scene,
}
#[path = "project_database.rs"]
mod database;
#[path = "project_directory.rs"]
mod directory;
#[path = "robot_directory.rs"]
pub mod robot_directory;
type DatabaseAssetCache =
    std::sync::Mutex<BTreeMap<String, (arena_storage::authoring::Resource, Vec<String>)>>;
pub struct ProjectStore {
    database: Option<std::sync::Arc<arena_storage::Postgres>>,
    database_versions: BTreeMap<String, i64>,
    database_assets: DatabaseAssetCache,
    registered_geometry: BTreeMap<String, crate::variants::RegisteredGeometry>,
    bootstrap_libraries: BTreeMap<String, String>,
    database_platform: Option<arena_config::Platform>,
    database_references: BTreeMap<String, PathBuf>,
    database_active: Option<String>,
    pub definitions: Vec<crate::catalog::RobotDefinition>,
    source: PathBuf,
    program_sources: BTreeMap<String, arena_config::RobotDefinition>,
    prototypes: BTreeMap<String, PathBuf>,
    directory: PathBuf,
    id: String,
    sources: BTreeMap<String, Source>,
    templates: BTreeMap<String, (RobotInstance, Template)>,
}
fn verify_preview_asset(scene: &Scene, resource: &World) -> Result<()> {
    let url = resource
        .mesh_url
        .as_deref()
        .context("world has no verified editor preview")?;
    ensure!(
        url.starts_with("/assets/worlds/") && !url.contains("..") && !url.contains('\\'),
        "invalid world preview URL"
    );
    let path = scene.world.as_ref().context("world absent")?;
    let preview: Preview =
        serde_json::from_slice(&std::fs::read(path.with_extension("preview.json"))?)?;
    let bytes = std::fs::read(crate::workbench::root().join(url.trim_start_matches('/')))
        .context("world preview asset unavailable; rebuild frontend")?;
    ensure!(
        fingerprint(&bytes) == preview.mesh_fingerprint,
        "editor preview differs from Webots visual mesh; rebuild frontend"
    );
    Ok(())
}
fn valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn revision(doc: &Document) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_vec(doc).unwrap().hash(&mut hash);
    format!("{:016x}", hash.finish())
}
impl ProjectStore {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
    pub fn with_database(
        config: &LoadedPlatform,
        state: &Path,
        database: std::sync::Arc<arena_storage::Postgres>,
        import: Option<&serde_json::Value>,
    ) -> Result<Self> {
        let mut store = Self::new(config, state)?;
        store.enable_database(database, config, import)?;
        Ok(store)
    }
    pub fn new(config: &LoadedPlatform, state: &Path) -> Result<Self> {
        let source = config.source_path.clone();
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        source.hash(&mut hash);
        let directory = state.join("editor").join(format!("{:016x}", hash.finish()));
        let mut definitions = Vec::new();
        let mut program_sources = BTreeMap::new();
        let mut prototypes = BTreeMap::new();
        let mut sources = BTreeMap::new();
        let mut templates = BTreeMap::new();
        let (id, selections) = if let Some(project) = &config.platform.project {
            let project: Project =
                serde_json::from_slice(&std::fs::read(source.parent().unwrap().join(project))?)?;
            (
                project.id,
                project
                    .scenes
                    .keys()
                    .map(|key| (key.clone(), Some(key.clone())))
                    .collect::<Vec<_>>(),
            )
        } else {
            (
                config.scene.id.clone(),
                vec![(config.scene.id.clone(), None)],
            )
        };
        for (key, selection) in selections {
            ensure!(valid(&key), "invalid scene key");
            let loaded = arena_config::load_scene(&source, selection.as_deref(), None)?;
            for robot in &loaded.robots {
                prototypes.insert(
                    arena_config::definition_key(
                        &robot.definition.id,
                        robot.definition.version.as_deref(),
                    ),
                    robot.prototype.clone(),
                );
                program_sources
                    .entry(arena_config::definition_key(
                        &robot.definition.id,
                        robot.definition.version.as_deref(),
                    ))
                    .or_insert_with(|| robot.source_definition.clone());
            }
            for definition in crate::catalog::Catalog::from_config(&loaded).robots {
                if !definitions
                    .iter()
                    .any(|d: &crate::catalog::RobotDefinition| {
                        d.definition_id == definition.definition_id
                            && d.version == definition.version
                    })
                {
                    definitions.push(definition);
                }
            }
            for r in &loaded.robots {
                let template_key = r
                    .instance
                    .robot
                    .clone()
                    .unwrap_or_else(|| r.definition.id.clone());
                let mut instance = r.instance.clone();
                if instance.robot.is_none() {
                    // Absolute paths remain private and never enter the public draft.
                    let raw_scene_path = source.parent().unwrap().join(&config.platform.scene);
                    instance.definition = raw_scene_path
                        .parent()
                        .unwrap()
                        .join(&instance.definition)
                        .canonicalize()?;
                }
                instance.program_environment.clear();
                templates.entry(template_key.clone()).or_insert((
                    instance,
                    Template {
                        variant_id: "default".into(),
                        is_current: true,
                        variant_name: "默认配置".into(),
                        visual: crate::model_preview::visual(&r.prototype)?,
                        model_revision: crate::model_preview::revision(&r.prototype)?,
                        key: template_key,
                        definition_id: r.definition.id.clone(),
                        version: r.definition.version.clone(),
                        programs: r.definition.programs.iter().map(|p| p.id.clone()).collect(),
                        motors: crate::catalog::motors(&r.definition),
                    },
                ));
            }
            let mut scene = loaded.scene;
            if config.platform.project.is_none() {
                for instance in &mut scene.robots {
                    instance.definition = source
                        .parent()
                        .unwrap()
                        .join(&config.platform.scene)
                        .parent()
                        .unwrap()
                        .join(&instance.definition)
                        .canonicalize()?;
                }
            }
            sources.insert(key, Source { selection, scene });
        }
        let mut store = Self {
            database: None,
            database_versions: BTreeMap::new(),
            database_assets: Default::default(),
            registered_geometry: BTreeMap::new(),
            bootstrap_libraries: BTreeMap::new(),
            database_platform: None,
            database_references: BTreeMap::new(),
            database_active: None,
            definitions,
            program_sources,
            prototypes,
            source,
            directory,
            id,
            sources,
            templates,
        };
        store.import_declared_dependencies(config)?;
        Ok(store)
    }
    pub fn initial(&self, scene: &str) -> (String, String) {
        if let Some(active) = &self.database_active {
            return (
                active.clone(),
                self.document(active)
                    .map(|d| d.revision)
                    .unwrap_or_default(),
            );
        }
        self.sources
            .iter()
            .find(|(_, s)| s.scene.id == scene)
            .map(|(key, _)| {
                (
                    key.clone(),
                    if self.database.is_some() {
                        self.document(key).map(|d| d.revision).unwrap_or_default()
                    } else {
                        revision(&self.seed(key).unwrap())
                    },
                )
            })
            .unwrap_or_default()
    }
    fn seed(&self, key: &str) -> Result<Document> {
        let source = self.sources.get(key).context("unknown scene")?;
        Ok(Document {
            ground_rolling_resistance: source.scene.ground_rolling_resistance,
            ground_friction: source.scene.ground_friction,
            objects: source.scene.objects.clone(),
            id: source.scene.id.clone(),
            world: world(key, &source.scene)?,
            robots: source
                .scene
                .robots
                .iter()
                .map(|r| {
                    let template = r.robot.clone().unwrap_or_else(|| {
                        self.templates
                            .iter()
                            .find(|(_, (instance, _))| {
                                instance.definition == r.definition || instance.id == r.id
                            })
                            .map(|(key, _)| key.clone())
                            .unwrap_or_default()
                    });
                    Instance {
                        id: r.id.clone(),
                        model_revision: self
                            .templates
                            .get(&template)
                            .and_then(|(_, t)| t.model_revision.clone()),
                        template,
                        translation_m: r.translation_m,
                        yaw_rad: r.yaw_rad,
                        roll_rad: r.roll_rad,
                        pitch_rad: r.pitch_rad,
                        scale: r.scale,
                        programs: r.programs.clone(),
                    }
                })
                .collect(),
        })
    }
    fn path(&self, key: &str) -> Result<PathBuf> {
        ensure!(valid(key), "invalid scene key");
        Ok(self.directory.join(format!("{key}.json")))
    }
    pub fn document(&self, key: &str) -> Result<SceneDocument> {
        if let Some(db) = &self.database {
            ensure!(valid(key), "invalid scene key");
            let (revision, document) = db.scene(&self.id, key)?.context("unknown scene")?;
            return Ok(SceneDocument {
                key: key.into(),
                revision,
                document: serde_json::from_value(document)?,
            });
        }
        let path = self.path(key)?;
        let document = match std::fs::read(path) {
            Ok(bytes) => {
                let raw: serde_json::Value = serde_json::from_slice(&bytes)?;
                let mut document: Document = serde_json::from_slice(&bytes)?;
                if raw.get("world").is_none() {
                    document.world = self.seed(key)?.world;
                }
                if let Some(robots) = raw.get("robots").and_then(|v| v.as_array()) {
                    for (instance, raw) in document.robots.iter_mut().zip(robots) {
                        if raw.get("model_revision").is_none() {
                            instance.model_revision = self
                                .templates
                                .get(&instance.template)
                                .and_then(|(_, t)| t.model_revision.clone());
                        }
                    }
                }
                document
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => self.seed(key)?,
            Err(e) => return Err(e.into()),
        };
        Ok(SceneDocument {
            key: key.into(),
            revision: revision(&document),
            document,
        })
    }
    fn program_base(&self, key: &str) -> Result<arena_config::RobotDefinition> {
        if let Some(base) = self.program_sources.get(key) {
            let mut base = base.clone();
            self.restore_database_base(key, &mut base)?;
            return Ok(base);
        }
        let definition = self
            .definitions
            .iter()
            .find(|d| arena_config::definition_key(&d.definition_id, d.version.as_deref()) == key)
            .context("unknown robot definition")?;
        Ok(arena_config::RobotDefinition {
            operator_profile: definition.operator_profile,
            interfaces: None,
            config_version: 1,
            id: definition.definition_id.clone(),
            version: definition.version.clone(),
            model: arena_config::WebotsModel {
                prototype: PathBuf::new(),
                wheel_contacts: vec![],
                diagnostic_position_device: None,
            },
            can_buses: definition.can_buses.clone(),
            serial_ports: definition.serial_ports.clone(),
            programs: vec![],
            read_only_mounts: vec![],
            hardware: None,
        })
    }
    pub fn apply_programs(&self, config: &LoadedPlatform) -> Result<LoadedPlatform> {
        if config.scene.world.is_some() {
            let preview = world("loaded", &config.scene)?.context("world absent")?;
            verify_preview_asset(&config.scene, &preview)?;
        }
        for robot in &config.robots {
            crate::model_preview::verify(&robot.prototype)?;
        }
        config.with_programs(&self.program_overrides()?)
    }
    fn variant_base(&self, key: &str) -> Result<arena_config::RobotDefinition> {
        let mut base = self.program_base(key)?;
        let document = self.programs(key)?;
        base.programs = crate::programs::apply(&base, &document.programs)?;
        Ok(base)
    }
    pub fn variants(&self, key: &str) -> Result<Vec<crate::variants::Variant>> {
        if let Some(db) = &self.database {
            return db
                .proto_current(
                    *self
                        .database_versions
                        .get(key)
                        .context("unknown robot definition")?,
                )?
                .into_iter()
                .map(|(v, _)| Ok(serde_json::from_value(v)?))
                .collect();
        }
        crate::variants::list(
            self.prototypes
                .get(key)
                .context("unknown robot definition")?,
            &self.variant_base(key)?,
        )
    }
    pub fn delete_variant(
        &self,
        key: &str,
        id: &str,
        request: crate::variants::Delete,
    ) -> Result<()> {
        if let Some(db) = &self.database {
            return db.delete_proto(
                *self
                    .database_versions
                    .get(key)
                    .context("unknown robot definition")?,
                id,
                &request.revision,
            );
        }
        crate::variants::delete(
            self.prototypes
                .get(key)
                .context("unknown robot definition")?,
            &self.variant_base(key)?,
            id,
            request,
        )
    }
    pub fn save_variant(
        &self,
        key: &str,
        id: &str,
        request: crate::variants::Save,
    ) -> Result<crate::variants::Variant> {
        if self.database.is_some() {
            return self.database_save_variant(key, id, request);
        }
        crate::variants::save(
            self.prototypes
                .get(key)
                .context("unknown robot definition")?,
            &self.variant_base(key)?,
            id,
            request,
        )
    }
    pub fn variant_programs(&self, key: &str, id: &str) -> Result<crate::programs::Document> {
        let variant = self
            .variants(key)?
            .into_iter()
            .find(|v| v.id == id)
            .context("unknown PROTO")?;
        let programs = variant
            .spec
            .programs
            .unwrap_or(self.programs(key)?.programs);
        Ok(crate::programs::Document {
            revision: variant.revision,
            programs,
        })
    }
    pub fn save_variant_programs(
        &self,
        key: &str,
        id: &str,
        request: crate::programs::Save,
    ) -> Result<crate::programs::Document> {
        let mut variant = self
            .variants(key)?
            .into_iter()
            .find(|v| v.id == id)
            .context("unknown PROTO")?;
        ensure!(
            variant.revision == request.revision,
            "PROTO program revision conflict"
        );
        variant.spec.programs = Some(request.programs);
        let saved = self.save_variant(
            key,
            id,
            crate::variants::Save {
                revision: Some(variant.revision),
                spec: variant.spec,
            },
        )?;
        Ok(crate::programs::Document {
            revision: saved.revision,
            programs: saved.spec.programs.unwrap(),
        })
    }
    fn expanded_templates(&self) -> Result<BTreeMap<String, (RobotInstance, Template)>> {
        let mut result = BTreeMap::new();
        for (key, (instance, template)) in &self.templates {
            let definition_key =
                arena_config::definition_key(&template.definition_id, template.version.as_deref());
            let inherited_programs = self
                .programs(&definition_key)?
                .programs
                .into_iter()
                .map(|p| p.id)
                .collect::<Vec<_>>();
            let snapshots = if let Some(db) = &self.database {
                db.proto_templates(self.database_versions[&definition_key])?
            } else {
                let base = self.variant_base(&definition_key)?;
                crate::variants::snapshots(&self.prototypes[&definition_key], &base)?
                    .into_iter()
                    .map(|(v, current)| {
                        let effective = crate::variants::hardware_snapshot(&base, &v.spec)?;
                        Ok(arena_storage::authoring::ProtoTemplate {
                            id: v.id,
                            revision: v.revision,
                            name: v.spec.name,
                            visual: v.visual,
                            programs: v
                                .spec
                                .programs
                                .map(|p| p.into_iter().map(|p| p.id).collect()),
                            current,
                            motors: crate::catalog::motors(&effective),
                        })
                    })
                    .collect::<Result<Vec<_>>>()?
            };
            let mut default = template.clone();
            default.programs = inherited_programs;
            for variant in snapshots {
                if variant.id == "default" {
                    if variant.current {
                        default.motors = variant.motors;
                        if self.database.is_some()
                            && let Some(mut visual) = variant.visual
                        {
                            crate::variants::remove_geometry_revision(&mut visual);
                            if let Some(registered) = self.registered_geometry.get(&definition_key)
                            {
                                registered.project(&mut visual);
                            }
                            default.visual = Some(visual);
                            default.model_revision = Some(variant.revision);
                        }
                    }
                    continue;
                }
                let t = Template {
                    key: format!("{key}@{}@{}", variant.id, variant.revision),
                    variant_id: variant.id,
                    is_current: variant.current,
                    variant_name: variant.name,
                    visual: variant.visual,
                    model_revision: Some(variant.revision),
                    definition_id: template.definition_id.clone(),
                    version: template.version.clone(),
                    programs: variant.programs.unwrap_or_else(|| default.programs.clone()),
                    motors: variant.motors,
                };
                result.insert(t.key.clone(), (instance.clone(), t));
            }
            result.insert(key.clone(), (instance.clone(), default));
        }
        Ok(result)
    }
    pub fn device_models(&self) -> Result<crate::device_models::Document> {
        crate::device_models::document(&self.directory)
    }
    pub fn save_device_model(
        &self,
        name: &str,
        request: crate::device_models::Save,
    ) -> Result<crate::device_models::Entry> {
        crate::device_models::save(&self.directory, name, request)
    }
    pub fn delete_device_model(
        &self,
        name: &str,
        request: crate::device_models::Delete,
    ) -> Result<()> {
        crate::device_models::delete(&self.directory, name, request)
    }
    pub fn programs(&self, key: &str) -> Result<crate::programs::Document> {
        if let Some(db) = &self.database {
            let (revision, programs) = db
                .version_programs(
                    *self
                        .database_versions
                        .get(key)
                        .context("unknown robot definition")?,
                )?
                .context("program configuration absent")?;
            return Ok(crate::programs::Document {
                revision,
                programs: programs
                    .into_iter()
                    .map(serde_json::from_value)
                    .collect::<std::result::Result<Vec<_>, _>>()?,
            });
        }
        crate::programs::document(&self.directory, key, &self.program_base(key)?)
    }
    pub fn save_programs(
        &self,
        key: &str,
        request: crate::programs::Save,
    ) -> Result<crate::programs::Document> {
        if let Some(db) = &self.database {
            crate::programs::apply(&self.program_base(key)?, &request.programs)?;
            let revision = crate::programs::revision(&request.programs);
            db.save_version_programs_with_snapshots(
                *self
                    .database_versions
                    .get(key)
                    .context("unknown robot definition")?,
                Some(request.revision),
                revision,
                request
                    .programs
                    .iter()
                    .map(serde_json::to_value)
                    .collect::<std::result::Result<Vec<_>, _>>()?,
                self.inherited_program_snapshots(key, &request.programs)?,
            )?;
            return self.programs(key);
        }
        crate::programs::save(&self.directory, key, &self.program_base(key)?, request)
    }
    pub fn workspace(&self) -> Result<Workspace> {
        let mut keys = self
            .sources
            .keys()
            .cloned()
            .collect::<std::collections::BTreeSet<_>>();
        if let Some(db) = &self.database {
            keys = db.scene_keys(&self.id)?.into_iter().collect();
        } else if self.directory.exists() {
            for entry in std::fs::read_dir(&self.directory)? {
                let path = entry?.path();
                if path.extension().is_some_and(|s| s == "json")
                    && let Some(key) = path.file_stem().and_then(|s| s.to_str())
                {
                    keys.insert(key.into());
                }
            }
        }
        let scenes = keys
            .into_iter()
            .map(|key| {
                let d = self.document(&key)?;
                Ok(Summary {
                    key,
                    id: d.document.id,
                    robot_count: d.document.robots.len(),
                    revision: d.revision,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let expanded = self.expanded_templates()?;
        let templates = expanded.into_values().map(|(_, t)| t).collect();
        Ok(Workspace {
            loaded_scene: String::new(),
            loaded_revision: String::new(),
            id: self.id.clone(),
            scenes,
            templates,
        })
    }
    pub fn validate(&self, key: &str, document: &Document) -> Result<LoadedPlatform> {
        ensure!(valid(key) && valid(&document.id), "invalid scene identity");
        ensure!(document.robots.len() <= 64, "at most 64 robots");
        let source = self
            .sources
            .get(key)
            .or_else(|| self.sources.values().next())
            .context("no source scene")?;
        let mut scene = source.scene.clone();
        scene.world = if let Some(requested) = &document.world {
            let selected = self
                .sources
                .get(&requested.key)
                .context("unknown world resource")?;
            let actual =
                world(&requested.key, &selected.scene)?.context("world resource absent")?;
            ensure!(
                requested.fingerprint == actual.fingerprint
                    && requested.mesh_url == actual.mesh_url,
                "world resource revision conflict"
            );
            ensure!(
                actual.mesh_url.is_some(),
                "world has no verified editor preview; cannot run an invisible world"
            );
            verify_preview_asset(&selected.scene, &actual)?;
            selected.scene.world.clone()
        } else {
            None
        };
        scene.id = document.id.clone();
        scene.ground_friction = document.ground_friction;
        scene.ground_rolling_resistance = document.ground_rolling_resistance;
        scene.objects = document.objects.clone();
        let expanded = self.expanded_templates()?;
        scene.robots = document
            .robots
            .iter()
            .map(|edit| {
                let (template, metadata) = expanded
                    .get(&edit.template)
                    .context("unknown robot template")?;
                ensure!(
                    edit.model_revision == metadata.model_revision,
                    "robot model revision conflict: reload the scene"
                );
                let mut instance = template.clone();
                instance.id = edit.id.clone();
                instance.translation_m = edit.translation_m;
                instance.yaw_rad = edit.yaw_rad;
                instance.roll_rad = edit.roll_rad;
                instance.pitch_rad = edit.pitch_rad;
                instance.scale = edit.scale;
                // Source validation precedes immutable PROTO application; defer its private program IDs.
                instance.programs = if metadata.variant_id != "default" {
                    let key = arena_config::definition_key(
                        &metadata.definition_id,
                        metadata.version.as_deref(),
                    );
                    let source_ids = self
                        .programs(&key)?
                        .programs
                        .into_iter()
                        .map(|p| p.id)
                        .collect::<std::collections::BTreeSet<_>>();
                    edit.programs
                        .as_ref()
                        .map(|ids| {
                            ids.iter()
                                .filter(|id| source_ids.contains(*id))
                                .cloned()
                                .collect::<Vec<_>>()
                        })
                        .filter(|ids| !ids.is_empty())
                } else {
                    edit.programs.clone()
                };
                if let Some(original) = source.scene.robots.iter().find(|r| {
                    r.id == edit.id
                        && (r.robot == template.robot)
                        && (r.definition == template.definition || template.robot.is_some())
                }) {
                    instance.program_environment = original.program_environment.clone();
                }
                if let Some(environment) = self
                    .database_platform
                    .as_ref()
                    .and_then(|p| p.catalog.as_ref())
                    .and_then(|c| c.environment.get(key))
                    .and_then(|instances| instances.get(&edit.id))
                {
                    instance.program_environment = environment.clone();
                }
                Ok(instance)
            })
            .collect::<Result<Vec<_>>>()?;
        let mut loaded = if let Some(platform) = &self.database_platform {
            arena_config::load_bound_scene(
                &self.source,
                platform.clone(),
                scene,
                self.database_references.clone(),
                &self.program_overrides()?,
                &self
                    .database_references
                    .keys()
                    .map(|alias| {
                        let template = &self.templates[alias].1;
                        let key = arena_config::definition_key(
                            &template.definition_id,
                            template.version.as_deref(),
                        );
                        Ok((alias.clone(), self.program_base(&key)?))
                    })
                    .collect::<Result<BTreeMap<_, _>>>()?,
            )?
        } else {
            arena_config::load_scene_with_programs(
                &self.source,
                source.selection.as_deref(),
                Some(scene),
                &self.program_overrides()?,
            )?
        };
        for (robot, edit) in loaded.robots.iter_mut().zip(&document.robots) {
            let metadata = &expanded[&edit.template].1;
            if metadata.variant_id != "default" || self.database.is_some() {
                let key = arena_config::definition_key(
                    &metadata.definition_id,
                    metadata.version.as_deref(),
                );
                let variant = if let Some(db) = &self.database {
                    serde_json::from_value(
                        db.proto_snapshot(
                            self.database_versions[&key],
                            &metadata.variant_id,
                            if metadata.variant_id == "default" {
                                None
                            } else {
                                metadata.model_revision.clone()
                            },
                        )?
                        .context("unknown variant snapshot")?,
                    )?
                } else {
                    crate::variants::snapshots(&self.prototypes[&key], &self.program_base(&key)?)?
                        .into_iter()
                        .map(|(v, _)| v)
                        .find(|v| {
                            v.id == metadata.variant_id
                                && Some(&v.revision) == metadata.model_revision.as_ref()
                        })
                        .context("unknown variant snapshot")?
                };
                if self.database.is_some() {
                    let base = self.program_base(&key)?;
                    robot.source_definition.hardware = base.hardware;
                    robot.source_definition.interfaces = base.interfaces;
                    robot.source_definition.can_buses = base.can_buses;
                    robot.source_definition.serial_ports = base.serial_ports;
                }
                robot.instance.programs = edit.programs.clone();
                crate::variants::apply(robot, &self.prototypes[&key], &variant)?;
            }
        }
        Ok(loaded)
    }
    pub fn save(&self, key: &str, request: Save) -> Result<SceneDocument> {
        self.validate(key, &request.document)?;
        if let Some(db) = &self.database {
            db.save_scene(self.scene_input(key, &request.document)?, request.revision)?;
            return self.document(key);
        }
        let path = self.path(key)?;
        let current = if path.exists() || self.sources.contains_key(key) {
            Some(self.document(key)?)
        } else {
            None
        };
        match (&request.revision, current) {
            (Some(expected), Some(actual)) => ensure!(
                *expected == actual.revision,
                "revision conflict: reload the saved scene"
            ),
            (None, None) => {}
            _ => anyhow::bail!("revision conflict: reload the saved scene"),
        };
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.directory)?;
        let temporary = self.directory.join(format!(
            ".{key}-{}.pending",
            arena_robot_runtime::generation()
        ));
        let result: Result<()> = (|| {
            let mut file = std::fs::OpenOptions::new()
                .create_new(true)
                .mode(0o600)
                .write(true)
                .open(&temporary)?;
            file.write_all(&serde_json::to_vec_pretty(&request.document)?)?;
            file.sync_all()?;
            std::fs::rename(&temporary, &path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        result?;
        self.document(key)
    }
}

#[cfg(test)]
mod world_tests {
    use super::*;
    #[test]
    fn identity_transform_preserves_scene_bytes() {
        let original = concat!(
            r##"{"objects":[{"id":"box","geometry":{"kind":"box","size_m":[1.0,2.0,3.0]},"##,
            r##""translation_m":[0.0,0.0,0.0],"yaw_rad":0.0,"color":"#ffffff","mass_kg":null}],"##,
            r#""id":"scene","world":null,"robots":[{"id":"a","template":"rig","model_revision":null,"#,
            r#""translation_m":[0.0,0.0,0.0],"yaw_rad":0.0,"programs":null}]}"#,
        );
        let document: Document = serde_json::from_str(original).unwrap();
        assert_eq!(serde_json::to_string(&document).unwrap(), original);
    }

    #[test]
    fn preview_tracks_world_and_collision_mesh_bytes() {
        let root = std::env::temp_dir().join(format!(
            "arena-world-test-{}",
            arena_robot_runtime::generation()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("world.wbt");
        let text = "#VRML_SIM R2025a utf8\n";
        std::fs::write(&path, text).unwrap();
        std::fs::write(root.join("field.stl"), b"mesh").unwrap();
        std::fs::write(path.with_extension("preview.json"), serde_json::to_vec(&serde_json::json!({"world_text":text,"mesh":"field.stl","mesh_fingerprint":fingerprint(b"mesh"),"url":"/assets/worlds/field.stl"})).unwrap()).unwrap();
        let mut scene: Scene =
            serde_json::from_value(serde_json::json!({"config_version":1,"id":"test","robots":[]}))
                .unwrap();
        scene.world = Some(path.clone());
        let initial = world("test", &scene).unwrap().unwrap();
        assert!(initial.mesh_url.is_some());
        // 独立碰撞网格参与世界版本，碰撞资源被替换时必须拒绝加载。
        std::fs::write(root.join("collision.stl"), b"collision").unwrap();
        let metadata = serde_json::json!({"world_text":text,"mesh":"field.stl","mesh_fingerprint":fingerprint(b"mesh"),"url":"/assets/worlds/field.stl","collision":{"mesh":"collision.stl","mesh_fingerprint":fingerprint(b"collision")}});
        std::fs::write(
            path.with_extension("preview.json"),
            serde_json::to_vec(&metadata).unwrap(),
        )
        .unwrap();
        let split = world("test", &scene).unwrap().unwrap();
        assert_ne!(initial.fingerprint, split.fingerprint);
        std::fs::write(root.join("collision.stl"), b"changed").unwrap();
        assert!(
            world("test", &scene)
                .unwrap_err()
                .to_string()
                .contains("collision mesh changed")
        );
        std::fs::write(root.join("collision.stl"), b"collision").unwrap();
        std::fs::write(root.join("field.stl"), b"changed collision").unwrap();
        assert!(
            world("test", &scene)
                .unwrap_err()
                .to_string()
                .contains("mesh changed")
        );
        std::fs::write(root.join("field.stl"), b"mesh").unwrap();
        std::fs::write(&path, "different map").unwrap();
        assert!(
            world("test", &scene)
                .unwrap_err()
                .to_string()
                .contains("world changed")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}

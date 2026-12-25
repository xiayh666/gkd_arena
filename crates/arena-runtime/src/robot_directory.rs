//! Editable robot-library identities. Source deployment resources are reused explicitly.
use super::*;
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    pub name: String,
    pub version: String,
    pub source: Option<String>,
    pub model: Option<String>,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Delete {
    pub revision: String,
}
impl ProjectStore {
    pub fn create_robot(&mut self, request: Create) -> Result<serde_json::Value> {
        ensure!(
            valid(&request.name)
                && request.name.len() <= 48
                && !request.version.is_empty()
                && request
                    .version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                && request.version.len() <= 16,
            "invalid robot name/version"
        );
        let db = self
            .database
            .as_ref()
            .context("robot directory editing requires PostgreSQL")?
            .clone();
        let key = arena_config::definition_key(&request.name, Some(&request.version));
        ensure!(
            !self.database_versions.contains_key(&key),
            "robot identity conflict"
        );
        if let Some(model) = request.model.as_deref() {
            ensure!(
                request.source.is_none(),
                "choose either a model or a robot copy"
            );
            let input = model_input(&request.name, &request.version, model)?;
            db.create_blank_robot(
                &request.name,
                &request.version,
                input,
                &crate::programs::revision(&[]),
            )?;
            self.reload_robot_directory()?;
            return Ok(serde_json::json!({"key":key}));
        }
        if request.source.is_none() {
            let resource = arena_storage::authoring::Resource {
                uri: "asset://arena/EmptyRobot.proto".into(),
                fingerprint: crate::model_preview::fingerprint(EMPTY_PROTO.as_bytes()),
            };
            db.create_blank_robot(&request.name, &request.version, arena_storage::authoring::ProtoInput {
                version:0, source_models:Vec::new(), components:Vec::new(), programs:Vec::new(), models:Vec::new(), meshes:Vec::new(),
                interfaces:serde_json::to_value(arena_config::InterfaceConfiguration::default())?,
                model:resource.clone(), prototype:resource,
                variant:serde_json::json!({"id":"default","revision":crate::model_preview::fingerprint(EMPTY_PROTO.as_bytes()),"prototype":"EmptyRobot.proto","visual":null,"spec":{"name":"空白 PROTO","colors":{},"motors":{}}}),
            }, &crate::programs::revision(&[]))?;
            self.reload_robot_directory()?;
            return Ok(serde_json::json!({"key":key}));
        }
        let source_key = request.source.as_deref().unwrap();
        let source = *self
            .database_versions
            .get(source_key)
            .context("unknown source robot")?;
        let snapshots = self
            .variants(source_key)?
            .iter()
            .map(|v| self.proto_input(source_key, v))
            .collect::<Result<Vec<_>>>()?;
        let programs = self.programs(source_key)?;
        db.create_robot(arena_storage::robot_directory::CreateRobot {
            source,
            name: request.name,
            version: request.version,
            program_revision: programs.revision,
            programs: programs
                .programs
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<Vec<_>, _>>()?,
            snapshots,
        })?;
        self.reload_robot_directory()?;
        Ok(serde_json::json!({"key":key}))
    }
    pub fn robot_usage(&self, key: &str) -> Result<serde_json::Value> {
        let db = self
            .database
            .as_ref()
            .context("robot directory editing requires PostgreSQL")?;
        let version = *self
            .database_versions
            .get(key)
            .context("unknown robot version")?;
        let mut result = db.robot_usage(version)?;
        result["revision"] = serde_json::json!(
            self.variants(key)?
                .iter()
                .find(|v| v.id == "default")
                .context("default PROTO missing")?
                .revision
        );
        Ok(result)
    }
    pub fn delete_robot(&mut self, key: &str, request: Delete) -> Result<()> {
        let db = self
            .database
            .as_ref()
            .context("robot directory editing requires PostgreSQL")?;
        let version = *self
            .database_versions
            .get(key)
            .context("unknown robot version")?;
        db.delete_robot(version, &request.revision)?;
        self.reload_robot_directory()
    }
    fn reload_robot_directory(&mut self) -> Result<()> {
        let db = self.database.as_ref().context("database missing")?.clone();
        let platform = self
            .database_platform
            .clone()
            .context("database deployment missing")?;
        let replacement = Self::open_database(
            &self.source,
            platform,
            self.directory.parent().context("state directory missing")?,
            db,
        )?;
        *self = replacement;
        Ok(())
    }
}

pub(crate) const EMPTY_PROTO: &str = "#VRML_SIM R2025a utf8\nPROTO EmptyRobot [\n field SFVec3f translation 0 0 0\n field SFRotation rotation 0 0 1 0\n field SFString name \"robot\"\n field SFString controller \"<extern>\"\n] { Robot { translation IS translation rotation IS rotation name IS name controller IS controller children [] } }\n";

pub(crate) fn model_root() -> PathBuf {
    std::env::var_os("ARENA_ROBOT_MODELS")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/robots"))
}

// Only expose installed, previewed sources. Never accept a client filesystem path.
fn installed_models() -> Result<BTreeMap<String, PathBuf>> {
    let root = model_root().canonicalize()?;
    let mut stack = vec![root.clone()];
    let mut models = BTreeMap::new();
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            let kind = entry.file_type()?;
            if kind.is_dir() {
                if path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(".pending-")
                {
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !kind.is_file()
                || path.extension().and_then(|e| e.to_str()) != Some("proto")
                || path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("ArenaVariant")
                || !path.with_extension("editor.json").is_file()
            {
                continue;
            }
            let id = path.strip_prefix(&root)?.to_string_lossy().into_owned();
            models.insert(id, path);
        }
    }
    Ok(models)
}

pub(crate) fn model_choices() -> Result<serde_json::Value> {
    let mut choices = Vec::new();
    for (id, path) in installed_models()? {
        let Some(visual) = crate::model_preview::visual(&path).ok().flatten() else {
            continue;
        };
        let Some(url) = visual["url"].as_str() else {
            continue;
        };
        if !url.starts_with("/assets/robots/")
            || url.contains("..")
            || !crate::workbench::root()
                .join(url.trim_start_matches('/'))
                .is_file()
        {
            continue;
        }
        let count = visual["hinges"]
            .as_array()
            .map_or(0, |h| h.iter().filter(|j| j["passive"] == false).count());
        choices.push(serde_json::json!({"id":id,"drives":count,"visual":visual}));
    }
    Ok(choices.into())
}

pub(super) fn draft(
    id: &str,
    version: &str,
    model: &str,
) -> Result<(PathBuf, arena_config::RobotDefinition)> {
    let path = installed_models()?
        .remove(model)
        .context("unknown installed robot model")?;
    let joints = crate::robot_joints::discover(&path)?
        .into_iter()
        .filter(|h| !h.passive)
        .map(|h| h.name)
        .collect::<Vec<_>>();
    let base: arena_config::RobotDefinition = serde_json::from_value(serde_json::json!({
        "config_version":1,"id":id,"version":version,"programs":[],"model":{"prototype":path},
        "hardware":{"devices":{"schema_version":1,"joints":joints,"motors":[],"command_timeout_ms":50,"sample_timeout_ms":50}}
    }))?;
    base.validate_authoring()?;
    Ok((path, base))
}

fn model_input(
    id: &str,
    version: &str,
    model: &str,
) -> Result<arena_storage::authoring::ProtoInput> {
    use arena_storage::authoring::{ProtoInput, Resource};
    let (path, base) = draft(id, version, model)?;
    crate::model_preview::verify(&path)?;
    let mut variant = crate::variants::base_variant(&path, &base)?;
    let visual = variant.visual.as_mut().context("missing preview")?;
    visual["installed_model"] = model.into();
    let uri = visual["url"].as_str().context("missing URL")?.to_owned();
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(path.with_extension("editor.json"))?)?;
    let meshes = visual["part_meshes"]
        .as_object()
        .context("missing parts")?
        .values()
        .flat_map(|v| v.as_array().into_iter().flatten())
        .filter_map(|m| m.as_str().map(str::to_owned))
        .collect();
    Ok(ProtoInput {
        version: 0,
        source_models: vec![],
        components: vec![],
        programs: vec![],
        models: vec![],
        meshes,
        interfaces: serde_json::to_value(&variant.spec.interfaces)?,
        model: Resource {
            uri,
            fingerprint: manifest["glb_fingerprint"]
                .as_str()
                .context("missing GLB fingerprint")?
                .into(),
        },
        prototype: Resource {
            uri: format!("asset://robots/{id}:{version}/{}", variant.prototype),
            fingerprint: manifest["prototype_fingerprint"]
                .as_str()
                .context("missing prototype fingerprint")?
                .into(),
        },
        variant: serde_json::to_value(variant)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_choice_does_not_copy_devices_or_programs() {
        assert!(draft("sample", "1.0.0", "../outside.proto").is_err());
        let pick = "infantry/model/Infantry.proto";
        let (_, base) = draft("sample", "1.0.0", pick).unwrap();
        let hardware = base.hardware.unwrap();
        assert_eq!(hardware.devices.joints.len(), 10);
        assert!(hardware.devices.motors.is_empty() && base.programs.is_empty());
    }
    #[test]
    #[ignore = "requires built frontend assets"]
    fn installed_model_snapshots() {
        for (pick, axes) in [
            ("infantry/model/Infantry.proto", 10),
            ("assembly27/1.0.7/model/Heavy.proto", 12),
        ] {
            let input = model_input("sample", "1.0.0", pick).unwrap();
            assert_eq!(
                input.variant["visual"]["hinges"].as_array().unwrap().len(),
                axes
            );
            assert!(!input.meshes.is_empty());
        }
    }
}

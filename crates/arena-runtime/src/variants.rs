//! Version-local configuration variants. Each save publishes an immutable PROTO snapshot.
use crate::model_preview::fingerprint;
use anyhow::{Context, Result, ensure};
use arena_config::RobotDefinition;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub name: String,
    pub kind: EntryKind,
    #[serde(default)]
    pub component_type: ComponentType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motor: Option<arena_devices::MotorSpec>,
    #[serde(default)]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<CameraConfiguration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lidar: Option<crate::lidars::Configuration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoConfiguration>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CameraConfiguration {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub mount: crate::cameras::Mount,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub fov_deg: f64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct VideoConfiguration {
    pub codec: String,
    pub bitrate_mbps: f64,
}
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ComponentType {
    #[default]
    Custom,
    Camera,
    Lidar,
    Video,
    Motor,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Component,
    Appearance,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub programs: Option<Vec<crate::programs::Spec>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub device_models: Vec<arena_devices::ModelDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interfaces: Option<arena_config::InterfaceConfiguration>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub component_names: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_components: Vec<String>,
    pub name: String,
    pub colors: BTreeMap<String, String>,
    pub motors: BTreeMap<String, String>,
    /// Base motor identifiers are stable across display-name and interface changes.
    /// Omit an empty map to preserve the content hash of pre-drive snapshots.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub motor_drives: BTreeMap<String, arena_devices::DriveSettings>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub parts: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub mesh_colors: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub entries: BTreeMap<String, Entry>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Variant {
    pub id: String,
    pub revision: String,
    pub spec: Spec,
    pub prototype: String,
    pub visual: Option<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    pub revision: Option<String>,
    pub spec: Spec,
}
#[derive(Default, Deserialize, Serialize)]
struct Index {
    variants: Vec<Variant>,
    #[serde(default)]
    history: Vec<Variant>,
}
fn index_path(proto: &Path, definition: &RobotDefinition) -> PathBuf {
    let key = arena_config::definition_key(&definition.id, definition.version.as_deref());
    proto.with_extension(format!("{}.variants.json", fingerprint(key.as_bytes())))
}
fn index(proto: &Path, definition: &RobotDefinition) -> Result<Index> {
    match std::fs::read(index_path(proto, definition)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Index::default()),
        Err(e) => Err(e.into()),
    }
}
fn preview(proto: &Path) -> Result<Option<Value>> {
    match std::fs::read(proto.with_extension("editor.json")) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(crate) fn remove_geometry_revision(visual: &mut Value) {
    if let Some(object) = visual.as_object_mut() {
        object.remove("geometry_revision");
    }
}
fn asset_path(url: &str) -> Result<PathBuf> {
    ensure!(
        url.starts_with("/assets/robots/") && !url.contains("..") && !url.contains('\\'),
        "invalid model asset"
    );
    Ok(crate::workbench::root().join(url.trim_start_matches('/')))
}
fn glb_json(path: &Path) -> Result<Value> {
    let mut file = std::fs::File::open(path)?;
    let mut header = [0u8; 20];
    file.read_exact(&mut header)?;
    ensure!(&header[..4] == b"glTF", "invalid GLB");
    let size = u32::from_le_bytes(header[12..16].try_into()?) as usize;
    ensure!(size <= 16 * 1024 * 1024, "GLB JSON too large");
    let mut json = vec![0; size];
    file.read_exact(&mut json)?;
    Ok(serde_json::from_slice(&json)?)
}
fn glb(bytes: &[u8]) -> Result<(Value, &[u8])> {
    ensure!(bytes.len() >= 20 && &bytes[..4] == b"glTF", "invalid GLB");
    let size = u32::from_le_bytes(bytes[12..16].try_into()?) as usize;
    ensure!(20 + size <= bytes.len(), "invalid GLB JSON length");
    Ok((
        serde_json::from_slice(&bytes[20..20 + size])?,
        &bytes[20 + size..],
    ))
}
// Part names come from the PROTO projection, never a parallel handcrafted model.
fn parts(gltf: &Value) -> BTreeMap<String, Vec<String>> {
    let mut result = BTreeMap::new();
    if let Some(nodes) = gltf["nodes"].as_array() {
        for node in nodes {
            if node.get("mesh").is_some() {
                continue;
            }
            let Some(children) = node["children"].as_array() else {
                continue;
            };
            let names: Vec<String> = children
                .iter()
                .filter_map(|i| {
                    let child = nodes.get(i.as_u64()? as usize)?;
                    child.get("mesh")?;
                    Some(child["name"].as_str()?.to_owned())
                })
                .collect();
            if !names.is_empty()
                && let Some(name) = node["name"].as_str()
            {
                result.insert(name.into(), names);
            }
        }
    }
    result
}
fn hex(rgb: &Value) -> String {
    let channel = |i| {
        (rgb[i].as_f64().unwrap_or(0.) * 255.)
            .round()
            .clamp(0., 255.) as u8
    };
    format!("#{:02x}{:02x}{:02x}", channel(0), channel(1), channel(2))
}
fn rgb(color: &str) -> Result<[f64; 3]> {
    ensure!(
        color.len() == 7
            && color.starts_with('#')
            && color[1..].bytes().all(|c| c.is_ascii_hexdigit()),
        "invalid color; expected #RRGGBB"
    );
    Ok([
        u8::from_str_radix(&color[1..3], 16)? as f64 / 255.,
        u8::from_str_radix(&color[3..5], 16)? as f64 / 255.,
        u8::from_str_radix(&color[5..7], 16)? as f64 / 255.,
    ])
}
pub fn base_variant(proto: &Path, definition: &RobotDefinition) -> Result<Variant> {
    let mut colors = BTreeMap::new();
    let mut mesh_colors = BTreeMap::new();
    let mut manifest = preview(proto)?;
    if let Some(manifest) = &mut manifest {
        manifest["visual"] = crate::model_preview::visual(proto)?.context("missing visual")?;
        remove_geometry_revision(&mut manifest["visual"]);
        let gltf = glb_json(&asset_path(
            manifest["visual"]["url"].as_str().context("missing GLB")?,
        )?)?;
        // Preserve accents when a rigid part has more than one material.
        let palette: BTreeMap<_, _> = gltf["materials"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| {
                Some((
                    m["name"].as_str()?,
                    hex(&m["pbrMetallicRoughness"]["baseColorFactor"]),
                ))
            })
            .collect();
        for (part, shapes) in parts(&gltf) {
            if let Some(base) = palette.get(shapes[0].as_str()) {
                colors.insert(part, base.clone());
                for shape in shapes {
                    if let Some(color) = palette.get(shape.as_str()).filter(|c| *c != base) {
                        mesh_colors.insert(shape, color.clone());
                    }
                }
            }
        }
    }
    let motors = definition
        .hardware
        .iter()
        .flat_map(|h| &h.devices.motors)
        .map(|m| (m.name.clone(), m.model.clone()))
        .collect();
    if let Some(m) = &mut manifest {
        let gltf = glb_json(&asset_path(
            m["visual"]["url"].as_str().context("missing GLB")?,
        )?)?;
        m["visual"]["part_meshes"] = json!(parts(&gltf));
    }
    let spec = Spec {
        programs: None,
        device_models: Vec::new(),
        interfaces: Some(arena_config::InterfaceConfiguration::from_robot(definition)),
        component_names: BTreeMap::new(),
        removed_components: Vec::new(),
        name: "默认配置".into(),
        colors,
        motors,
        motor_drives: BTreeMap::new(),
        parts: BTreeMap::new(),
        mesh_colors,
        entries: BTreeMap::new(),
    };
    let mut revision_bytes = std::fs::read(proto)?;
    revision_bytes.extend(serde_json::to_vec(&spec)?);
    let default = Variant {
        id: "default".into(),
        revision: manifest
            .as_ref()
            .and_then(|m| m["model_revision"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| fingerprint(&revision_bytes)),
        spec,
        prototype: proto.file_name().unwrap().to_string_lossy().into(),
        visual: manifest.map(|m| m["visual"].clone()),
    };
    Ok(default)
}

/// The registration tool binds the source preview to hardware and authoring
/// metadata. Its revision includes the original motor order and the versioned
/// registration salt. Keep these bytes stable for already published robots.
pub fn registered_variant(
    proto: &Path,
    definition: &RobotDefinition,
    mut variant: Variant,
) -> Result<Variant> {
    let manifest = preview(proto)?.context("missing registration preview")?;
    let hardware = definition.hardware.as_ref();
    if let Some(names) = manifest.get("component_names") {
        variant.spec.component_names = serde_json::from_value(names.clone())?;
        variant.spec.component_names.retain(|key, _| {
            hardware
                .into_iter()
                .flat_map(|h| &h.devices.motors)
                .any(|m| key == &format!("motor:{}", m.name))
        });
    }
    // Imported previews can bind each motor directly to its own mesh part.
    for motor in hardware.into_iter().flat_map(|h| &h.devices.motors) {
        let part = match motor.joint.as_str() {
            "gimbal_yaw" => "yaw",
            "gimbal_pitch" => "pitch",
            joint => joint,
        };
        if let Some(meshes) = variant.visual.as_ref().and_then(|v| {
            v["joint_meshes"]
                .get(&motor.joint)
                .or_else(|| v["part_meshes"].get(part))
        }) {
            variant.spec.parts.insert(
                format!("motor:{}", motor.name),
                serde_json::from_value(meshes.clone())?,
            );
        }
    }
    // Remote transmissions can bind the fixed input motor and driven link.
    if let Some(parts) = manifest.get("component_parts") {
        let parts: std::collections::BTreeMap<String, Vec<String>> =
            serde_json::from_value(parts.clone())?;
        for (key, meshes) in parts {
            ensure!(
                variant.spec.parts.contains_key(&key),
                "unknown component {key}"
            );
            variant.spec.parts.insert(key, meshes);
        }
    }
    let mut interfaces = arena_config::InterfaceConfiguration::from_robot(definition);
    for motor in hardware.into_iter().flat_map(|h| &h.devices.motors) {
        interfaces.components.insert(
            format!("motor:{}", motor.name),
            arena_config::Connection {
                interface: motor.bus.clone(),
                address: Some(motor.id),
            },
        );
    }
    for remote in hardware.into_iter().flat_map(|h| &h.remotes) {
        interfaces.components.insert(
            format!("remote:{}", remote.name),
            arena_config::Connection {
                interface: remote.serial_port.clone(),
                address: None,
            },
        );
    }
    variant.spec.interfaces = Some(interfaces);
    let mut revision_bytes = std::fs::read(proto)?;
    revision_bytes.extend(serde_json::to_vec(&variant.spec)?);
    revision_bytes.extend(serde_json::to_vec(&definition.hardware)?);
    revision_bytes.extend_from_slice(b"visual-snapshot-revision-v3-electromagnets");
    variant.revision = fingerprint(&revision_bytes);
    if let Some(visual) = variant.visual.as_mut() {
        visual["model_revision"] = json!(variant.revision);
    }
    Ok(variant)
}

/// A registration has its own immutable hash. The geometry below is derived
/// from the deployment files, never copied from a client or a stored marker.
pub(crate) struct RegisteredGeometry {
    default: Variant,
    assets: Arc<DeploymentAssets>,
}

// A deployment's files are immutable for the lifetime of the open store.
// Only sibling projects share this projection. A new deployment starts cold.
struct DeploymentAssets {
    prototype: PathBuf,
    model: PathBuf,
    manifest: Value,
    definition: Value,
    base: Variant,
}

// Only these declaration fields contribute to the default variant.
fn geometry_definition(source: &RobotDefinition) -> Result<Value> {
    Ok(serde_json::to_value((
        &source.id,
        &source.version,
        &source.hardware,
        arena_config::InterfaceConfiguration::from_robot(source),
    ))?)
}

fn same_asset(a: &Value, b: &Value) -> bool {
    ["url", "source_sha256", "model_revision"]
        .iter()
        .all(|field| a[*field] == b[*field])
}

impl RegisteredGeometry {
    pub(crate) fn projected_default(&self) -> Variant {
        let mut default = self.default.clone();
        if let Some(visual) = &mut default.visual {
            self.project(visual);
        }
        default
    }

    pub(crate) fn project(&self, visual: &mut Value) {
        if self
            .default
            .visual
            .as_ref()
            .is_some_and(|v| same_asset(visual, v))
        {
            visual["geometry_revision"] = json!(self.assets.base.revision);
        }
    }

    fn matches(&self, default: &Variant, source: &Variant) -> Result<bool> {
        Ok(self.assets.base.revision == source.revision
            && self.default.revision == default.revision
            && self.default.prototype == default.prototype
            && self
                .default
                .visual
                .as_ref()
                .zip(default.visual.as_ref())
                .is_some_and(|(a, b)| same_asset(a, b) && b.get("geometry_revision").is_none())
            && self
                .default
                .visual
                .as_ref()
                .zip(source.visual.as_ref())
                .is_some_and(|(a, b)| {
                    a["url"] == b["url"] && a["source_sha256"] == b["source_sha256"]
                })
            && serde_json::to_value(&self.default.spec)? == serde_json::to_value(&default.spec)?)
    }
}

fn ordered_hardware(definition: &RobotDefinition) -> Result<Value> {
    let mut hardware = definition.hardware.clone();
    if let Some(h) = &mut hardware {
        // PostgreSQL returns component rows by entry key. The registration
        // hash still uses source order, only this equality check sorts rows.
        h.devices.motors.sort_by(|a, b| a.name.cmp(&b.name));
        h.electromagnets.sort_by(|a, b| a.name.cmp(&b.name));
        h.remotes.sort_by(|a, b| a.name.cmp(&b.name));
        h.imus.sort_by(|a, b| a.name.cmp(&b.name));
    }
    Ok(serde_json::to_value(hardware)?)
}

pub(crate) fn registered_geometry(
    proto: &Path,
    source: &RobotDefinition,
    frozen: &RobotDefinition,
    default: &Variant,
    previous: Option<&RegisteredGeometry>,
) -> Result<Option<RegisteredGeometry>> {
    if default.id != "default"
        || !has_drive(&default.spec)
        || default.visual.is_none()
        || crate::model_preview::revision(proto)?.as_deref() == Some(default.revision.as_str())
    {
        return Ok(None);
    }
    let Some(manifest) = preview(proto)? else {
        return Ok(None);
    };
    let prototype = proto.canonicalize()?;
    let model =
        asset_path(manifest["visual"]["url"].as_str().context("missing GLB")?)?.canonicalize()?;
    let definition = geometry_definition(source)?;
    let reusable = previous.filter(|v| {
        v.default.revision == default.revision
            && v.assets.prototype == prototype
            && v.assets.model == model
            && v.assets.manifest == manifest
            && v.assets.definition == definition
    });
    let assets = match reusable {
        Some(v) => v.assets.clone(),
        None => Arc::new(DeploymentAssets {
            prototype,
            model,
            manifest,
            definition,
            base: base_variant(proto, source)?,
        }),
    };
    let verified = registration_candidate(proto, source, frozen, default, assets)?;
    if verified.is_some() && reusable.is_none() {
        crate::model_preview::verify(proto)?;
    }
    Ok(verified)
}

fn registration_candidate(
    proto: &Path,
    source: &RobotDefinition,
    frozen: &RobotDefinition,
    default: &Variant,
    assets: Arc<DeploymentAssets>,
) -> Result<Option<RegisteredGeometry>> {
    let base = &assets.base;
    let Some(visual) = base.visual.as_ref() else {
        return Ok(None);
    };
    if visual["model_revision"] != base.revision
        || !visual["source_sha256"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
    {
        return Ok(None);
    }
    let mut expected = source.clone();
    let registration = (
        source.id.as_str(),
        source.version.as_deref(),
        default.revision.as_str(),
        base.revision.as_str(),
    );
    let sequential = matches!(
        registration,
        (
            "heavy",
            Some("1.0.6"),
            "21bba6a2452a45a8",
            "ae2fcd2172e49a2f"
        )
    );
    if sequential && let Some(h) = &mut expected.hardware {
        // The first published Heavy used sequential feedback addresses,
        // unit transmission and no encoder calibration on either arm.
        for motor in &mut h.devices.motors {
            if arena_devices::damiao_drive(motor).is_some() {
                motor.protocol_config = json!({"master_id":16 + motor.id});
                motor.ratio = 1.;
                motor.direction = 1;
                motor.encoder_offset_rad = 0.;
            }
        }
    }
    if ordered_hardware(&expected)? != ordered_hardware(frozen)? {
        return Ok(None);
    }
    let mut registered = registered_variant(proto, &expected, base.clone())?;
    if sequential {
        registered.spec.colors.clear();
        registered.spec.mesh_colors.clear();
    }
    // Historical hashes are immutable. Their exact source pairing still
    // requires an independently reconstructed spec and hardware match.
    if sequential
        || matches!(
            registration,
            (
                "heavy",
                Some("1.0.7"),
                "2268a22200bb8bbb",
                "62d44df22a55a98a"
            )
        )
    {
        registered.revision.clone_from(&default.revision);
        registered
            .visual
            .as_mut()
            .context("missing registered visual")?["model_revision"] = json!(default.revision);
    }
    let verified = RegisteredGeometry {
        default: registered,
        assets,
    };
    if !verified.matches(default, &verified.assets.base)? {
        return Ok(None);
    }
    Ok(Some(verified))
}

pub fn list(proto: &Path, definition: &RobotDefinition) -> Result<Vec<Variant>> {
    let mut all = vec![base_variant(proto, definition)?];
    for mut variant in index(proto, definition)?.variants {
        verify_geometry_revision(proto, &all[0], &mut variant)?;
        all.push(variant);
    }
    Ok(all)
}
pub fn snapshots(proto: &Path, definition: &RobotDefinition) -> Result<Vec<(Variant, bool)>> {
    let mut all: Vec<_> = list(proto, definition)?
        .into_iter()
        .map(|v| (v, true))
        .collect();
    for mut variant in index(proto, definition)?.history {
        verify_geometry_revision(proto, &all[0].0, &mut variant)?;
        all.push((variant, false));
    }
    Ok(all)
}
pub fn apply(robot: &mut arena_config::LoadedRobot, proto: &Path, variant: &Variant) -> Result<()> {
    let path = proto.parent().unwrap().join(&variant.prototype);
    ensure!(
        Path::new(&variant.prototype).components().count() == 1
            && variant.prototype.ends_with(".proto"),
        "invalid variant prototype"
    );
    let mut definition = robot.source_definition.clone();
    apply_spec(&mut definition, &variant.spec, &path)?;
    definition.model.prototype = path.clone();
    robot.source_definition = definition;
    // Keep the full program set during validation; selection is applied afterwards.
    robot.programs_pinned = variant.spec.programs.is_some();
    let mut current = robot.source_definition.clone();
    for program in &mut current.programs {
        if let Some(previous) = robot
            .definition
            .programs
            .iter()
            .find(|p| p.id == program.id)
        {
            for (name, value) in &previous.environment {
                if name != "ARENA_INTERFACES" {
                    program.environment.insert(name.clone(), value.clone());
                }
            }
        }
    }
    robot.definition = current;
    robot.select_programs()?;
    robot.definition.validate()?;
    robot.prototype = path;
    crate::model_preview::verify(&robot.prototype)?;
    Ok(())
}
fn apply_spec(definition: &mut RobotDefinition, spec: &Spec, proto: &Path) -> Result<()> {
    // Only extend the device list with verified motor/sensor pairs from the
    // actual prototype. Stored UI metadata cannot authorize a new binding.
    if let Some(h) = &definition.hardware {
        let mut discovered = None;
        for m in spec.entries.values().filter_map(|e| e.motor.as_ref()) {
            if h.devices.joints.contains(&m.joint) {
                continue;
            }
            if discovered.is_none() {
                discovered = Some(crate::robot_joints::discover(proto)?);
            }
            ensure!(
                discovered
                    .as_ref()
                    .unwrap()
                    .iter()
                    .any(|j| !j.passive && j.name == m.joint),
                "no matching rotational motor and sensor for joint {}",
                m.joint
            );
        }
    }
    ensure!(
        spec.device_models.len() <= 128,
        "too many device model snapshots"
    );
    let mut names = std::collections::BTreeSet::new();
    for model in &spec.device_models {
        ensure!(names.insert(&model.name), "duplicate device model snapshot");
        crate::device_models::validate(model)?;
        let hardware = definition
            .hardware
            .as_mut()
            .context("robot has no motor hardware")?;
        hardware.models.retain(|m| m.name != model.name);
        hardware.models.push(model.clone());
    }
    if let Some(programs) = &spec.programs {
        let mut program_base = definition.clone();
        if let Some(interfaces) = &spec.interfaces {
            let mut endpoints = interfaces.clone();
            endpoints
                .components
                .retain(|id, _| !id.starts_with("component:"));
            program_base.interfaces = Some(endpoints);
            program_base.can_buses = interfaces.can.iter().map(|i| i.name.clone()).collect();
            program_base.serial_ports = interfaces.serial.iter().map(|i| i.name.clone()).collect();
        }
        definition.programs = crate::programs::apply(&program_base, programs)?;
    }
    apply_motors(definition, spec)?;
    remove_components(definition, &spec.removed_components)?;
    apply_entries(definition, &spec.entries)?;
    if let Some(interfaces) = &spec.interfaces {
        for key in interfaces
            .components
            .keys()
            .filter(|k| k.starts_with("component:"))
        {
            ensure!(
                spec.entries
                    .get(key)
                    .is_some_and(|entry| matches!(entry.kind, EntryKind::Component)),
                "unknown component interface binding"
            );
        }
        interfaces.apply(definition)?;
    }
    crate::cameras::apply_definition(definition, spec)?;
    crate::lidars::apply_definition(definition, spec)?;
    definition.validate_authoring()
}
fn remove_components(definition: &mut RobotDefinition, removed: &[String]) -> Result<()> {
    if let Some(hardware) = &mut definition.hardware {
        hardware
            .devices
            .motors
            .retain(|m| !removed.contains(&format!("motor:{}", m.name)));
        hardware
            .imus
            .retain(|m| !removed.contains(&format!("imu:{}", m.name)));
        hardware
            .remotes
            .retain(|m| !removed.contains(&format!("remote:{}", m.name)));
    }
    Ok(())
}
fn apply_entries(
    definition: &mut RobotDefinition,
    entries: &BTreeMap<String, Entry>,
) -> Result<()> {
    for entry in entries.values() {
        ensure!(entry.model.len() <= 128, "component model too long");
        ensure!(
            entry.description.len() <= 8192,
            "component description too long"
        );
        if let Some(camera) = &entry.camera {
            ensure!(
                matches!(entry.kind, EntryKind::Component)
                    && entry.component_type == ComponentType::Camera,
                "camera configuration requires camera component"
            );
            ensure!(
                (1..=16384).contains(&camera.width)
                    && (1..=16384).contains(&camera.height)
                    && camera.fps.is_finite()
                    && camera.fps > 0.
                    && camera.fps <= 1000.
                    && camera.fov_deg.is_finite()
                    && camera.fov_deg > 0.
                    && camera.fov_deg < 180.,
                "invalid camera configuration"
            );
        }
        if let Some(video) = &entry.video {
            ensure!(
                matches!(entry.kind, EntryKind::Component)
                    && entry.component_type == ComponentType::Video,
                "video configuration requires video component"
            );
            ensure!(
                ["h264", "h265"].contains(&video.codec.as_str())
                    && video.bitrate_mbps.is_finite()
                    && video.bitrate_mbps > 0.
                    && video.bitrate_mbps <= 1000.,
                "invalid video configuration"
            );
        }
        if matches!(entry.kind, EntryKind::Appearance) {
            ensure!(
                entry.component_type == ComponentType::Custom && entry.motor.is_none(),
                "appearance cannot contain hardware"
            );
            continue;
        }
        if entry.component_type == ComponentType::Motor {
            let motor = entry
                .motor
                .as_ref()
                .context("motor component requires motor configuration")?;
            ensure!(
                !motor.name.is_empty()
                    && motor.name.len() <= 64
                    && motor
                        .name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
                "invalid motor identifier"
            );
            let hardware = definition
                .hardware
                .as_mut()
                .context("robot has no declared motor hardware")?;
            if !hardware.devices.joints.contains(&motor.joint) {
                hardware.devices.joints.push(motor.joint.clone());
            }
            hardware.devices.motors.push(motor.clone());
        } else {
            ensure!(
                entry.motor.is_none(),
                "non-motor component cannot contain motor configuration"
            );
        }
    }
    Ok(())
}
fn apply_motors(definition: &mut RobotDefinition, spec: &Spec) -> Result<()> {
    let actual: Vec<_> = definition
        .hardware
        .iter()
        .flat_map(|h| &h.devices.motors)
        .map(|m| m.name.clone())
        .collect();
    ensure!(
        spec.motors.len() == actual.len() && actual.iter().all(|n| spec.motors.contains_key(n)),
        "variant must declare every existing motor"
    );
    if let Some(hardware) = &mut definition.hardware {
        for motor in &mut hardware.devices.motors {
            motor.model.clone_from(&spec.motors[&motor.name]);
        }
    }
    if spec.motor_drives.is_empty() {
        return Ok(());
    }
    let hardware = definition
        .hardware
        .as_mut()
        .context("robot has no motor hardware")?;
    let registry = hardware.registry()?;
    for (name, settings) in &spec.motor_drives {
        let motor = hardware
            .devices
            .motors
            .iter_mut()
            .find(|m| &m.name == name)
            .context("drive settings require an existing base motor")?;
        ensure!(
            !spec.removed_components.contains(&format!("motor:{name}")),
            "removed motor cannot retain drive settings: {name}"
        );
        let model = registry.model(&motor.model)?;
        ensure!(
            model.protocol == "float_velocity"
                && model.parameters["command_base"].as_u64() == Some(0x200),
            "motor {name} does not support Damiao drive settings"
        );
        settings.validate()?;
        // Preserve the version's wire options, including its legacy MIT
        // selection. Removing this override restores the original drive.
        motor.drive = Some(*settings);
    }
    Ok(())
}
// Token spans preserve all untouched PROTO bytes, including physics and comments.
pub(crate) fn tokens(text: &str) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    let mut result = Vec::new();
    while i < bytes.len() {
        if bytes[i].is_ascii_whitespace() || bytes[i] == b',' {
            i += 1;
            continue;
        }
        if bytes[i] == b'#' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        let start = i;
        if bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(bytes.len());
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
        } else if b"{}[]".contains(&bytes[i]) {
            i += 1;
        } else {
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && !b",{}[]".contains(&bytes[i])
            {
                i += 1;
            }
        }
        result.push((start, i));
    }
    result
}
fn recolor(text: &str, colors: &BTreeMap<String, [f64; 3]>, name: &str) -> Result<String> {
    ensure!(
        !text.contains("%{"),
        "template PROTO editing is unsupported"
    );
    let spans = tokens(text);
    let words: Vec<_> = spans.iter().map(|&(a, b)| &text[a..b]).collect();
    let mut edits = Vec::new();
    let mut matched = std::collections::BTreeSet::new();
    for i in 0..words.len() {
        if words[i] == "PROTO" {
            ensure!(i + 1 < words.len(), "invalid PROTO");
            edits.push((spans[i + 1].0, spans[i + 1].1, name.to_owned()));
        }
        if words[i] != "DEF" || words.get(i + 2) != Some(&"Shape") {
            continue;
        }
        let Some(color) = words.get(i + 1).and_then(|n| colors.get(*n)) else {
            continue;
        };
        let mut depth = 0;
        let mut found = false;
        for j in i + 3..words.len() {
            if words[j] == "{" {
                depth += 1;
            }
            if words[j] == "}" {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            if words[j] == "baseColor" {
                ensure!(
                    j + 3 < words.len()
                        && words[j + 1..j + 4].iter().all(|n| n.parse::<f64>().is_ok()),
                    "unsupported PROTO color field"
                );
                edits.push((
                    spans[j + 1].0,
                    spans[j + 3].1,
                    format!("{} {} {}", color[0], color[1], color[2]),
                ));
                found = true;
                break;
            }
        }
        ensure!(found, "named Shape has no editable baseColor");
        matched.insert(words[i + 1].to_owned());
    }
    ensure!(
        matched.len() == colors.len(),
        "preview contains shapes absent from PROTO"
    );
    edits.sort_by_key(|e| e.0);
    let mut output = text.to_owned();
    for (a, b, value) in edits.into_iter().rev() {
        output.replace_range(a..b, &value);
    }
    Ok(output)
}
pub(crate) fn publish_asset(name: &str, bytes: &[u8]) -> Result<()> {
    let root = crate::workbench::root();
    let mut roots = vec![root.clone()];
    // Vite serves public; the packaged runtime serves dist. Both use identical bytes.
    if root.file_name().is_some_and(|n| n == "dist")
        && let Some(parent) = root.parent()
    {
        roots.push(parent.join("public"));
    }
    for root in roots {
        let path = root.join("assets/robots").join(name);
        std::fs::create_dir_all(path.parent().unwrap())?;
        if !path.exists() {
            let temporary =
                path.with_extension(format!("{}.pending", arena_robot_runtime::generation()));
            let mut file = std::fs::File::create(&temporary)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            std::fs::rename(temporary, path)?;
        }
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Delete {
    pub revision: String,
}
pub fn delete(proto: &Path, base: &RobotDefinition, id: &str, request: Delete) -> Result<()> {
    ensure!(id != "default", "base PROTO cannot be deleted");
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(index_path(proto, base).with_extension("lock"))?;
    use std::os::fd::AsRawFd;
    ensure!(
        unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } == 0,
        "cannot lock variant index"
    );
    let mut index = index(proto, base)?;
    let position = index
        .variants
        .iter()
        .position(|v| v.id == id)
        .context("unknown PROTO")?;
    ensure!(
        index.variants[position].revision == request.revision,
        "variant revision conflict"
    );
    let removed = index.variants.remove(position);
    // Saved scenes retain their immutable snapshots after catalog removal.
    index.history.push(removed);
    let path = index_path(proto, base);
    let temporary = path.with_extension("pending");
    std::fs::write(&temporary, serde_json::to_vec_pretty(&index)?)?;
    std::fs::rename(temporary, path)?;
    Ok(())
}
fn has_drive(spec: &Spec) -> bool {
    arena_devices::builtin_models().iter().any(|model| {
        model.protocol == "float_velocity"
            && model.parameters["command_base"].as_u64() == Some(0x200)
            && spec.motors.values().any(|name| name == &model.name)
    })
}

/// A copy may have just a new display name, including when its last drive
/// override was cleared. Every other authoring field must be identical.
fn drive_copy(default: &Variant, spec: &Spec) -> Result<bool> {
    if default.id != "default" || !has_drive(&default.spec) || !default.spec.motor_drives.is_empty()
    {
        return Ok(false);
    }
    let mut inherited = spec.clone();
    inherited.name.clone_from(&default.spec.name);
    inherited.motor_drives.clear();
    Ok(serde_json::to_value(inherited)? == serde_json::to_value(&default.spec)?)
}

fn drive_visual(default: &Variant, revision: &str) -> Result<Value> {
    let mut visual = default.visual.clone().context("missing default visual")?;
    ensure!(
        visual["model_revision"] == default.revision,
        "default visual revision mismatch"
    );
    if visual.get("geometry_revision").is_none() {
        visual["geometry_revision"] = json!(default.revision);
    }
    visual["model_revision"] = json!(revision);
    Ok(visual)
}

/// Imported metadata and file-backed indexes are not a source of geometry
/// compatibility. Only accept a replica of the generated default-based asset.
pub(crate) fn verify_geometry_revision(
    proto: &Path,
    default: &Variant,
    v: &mut Variant,
) -> Result<()> {
    let Some(visual) = v
        .visual
        .as_ref()
        .filter(|value| value.get("geometry_revision").is_some())
    else {
        return Ok(());
    };
    let canonical = drive_visual(default, &v.revision)?;
    let stem = v
        .prototype
        .strip_suffix(".proto")
        .context("invalid variant prototype")?;
    ensure!(
        v.id != "default"
            && drive_copy(default, &v.spec)?
            && stem.starts_with("ArenaVariant")
            && stem.bytes().all(|b| b.is_ascii_alphanumeric())
            && [
                "geometry_revision",
                "model_revision",
                "url",
                "source_sha256"
            ]
            .iter()
            .all(|key| visual[*key] == canonical[*key]),
        "invalid drive geometry reference"
    );
    let expected = recolor(&std::fs::read_to_string(proto)?, &BTreeMap::new(), stem)?;
    let path = proto.parent().unwrap().join(&v.prototype);
    let source = preview(proto)?.context("missing default preview")?;
    let glb = source["glb_fingerprint"]
        .as_str()
        .context("missing GLB fingerprint")?;
    let generated = preview(&path)?.context("missing drive preview")?;
    ensure!(
        std::fs::read_to_string(&path)? == expected
            && variant_revision(&expected, &v.spec, glb)? == v.revision
            && generated["prototype_fingerprint"] == fingerprint(expected.as_bytes())
            && generated["model_revision"] == v.revision
            && generated["glb_fingerprint"] == glb
            && same_asset(&generated["visual"], &canonical)
            && generated["visual"]["geometry_revision"] == canonical["geometry_revision"],
        "drive prototype differs from default geometry"
    );
    v.visual = Some(canonical);
    Ok(())
}

pub fn generate(
    proto: &Path,
    base: &RobotDefinition,
    id: &str,
    request: Save,
    all: &[Variant],
) -> Result<Variant> {
    generate_with_registration(proto, base, id, request, all, None)
}

pub(crate) fn generate_with_registration(
    proto: &Path,
    base: &RobotDefinition,
    id: &str,
    request: Save,
    all: &[Variant],
    registration: Option<&RegisteredGeometry>,
) -> Result<Variant> {
    ensure!(
        id != "default"
            && !id.is_empty()
            && id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        "invalid variant id; default is read-only"
    );
    ensure!(
        !request.spec.name.trim().is_empty() && request.spec.name.chars().count() <= 64,
        "invalid variant name"
    );
    let existing = all.iter().find(|v| v.id == id);
    ensure!(
        request.revision.as_deref() == existing.map(|v| v.revision.as_str()),
        "variant revision conflict"
    );
    ensure!(
        all.len() < 65 || existing.is_some(),
        "at most 64 custom variants"
    );
    ensure!(
        request.spec.colors.keys().eq(all[0].spec.colors.keys()),
        "variant colors must match PROTO parts"
    );
    let mut keys: std::collections::BTreeSet<String> = base
        .hardware
        .iter()
        .flat_map(|h| {
            h.devices
                .motors
                .iter()
                .map(|m| format!("motor:{}", m.name))
                .chain(h.imus.iter().map(|m| format!("imu:{}", m.name)))
                .chain(h.remotes.iter().map(|m| format!("remote:{}", m.name)))
        })
        .chain(
            request
                .spec
                .colors
                .keys()
                .map(|name| format!("appearance:{name}")),
        )
        .chain(
            [
                ("vision_camera", "camera"),
                ("dji_video_transmitter", "video"),
            ]
            .into_iter()
            .filter(|(part, _)| request.spec.colors.contains_key(*part))
            .map(|(part, kind)| format!("{kind}:{part}")),
        )
        .collect();
    ensure!(
        request
            .spec
            .component_names
            .iter()
            .all(|(id, name)| keys.contains(id)
                && !name.trim().is_empty()
                && name.chars().count() <= 64),
        "invalid component display name"
    );
    if let Some(interfaces) = &request.spec.interfaces {
        for key in interfaces.components.keys() {
            let added_motor = key.strip_prefix("motor:").is_some_and(|name| {
                request
                    .spec
                    .entries
                    .values()
                    .any(|e| e.motor.as_ref().is_some_and(|m| m.name == name))
            });
            ensure!(
                keys.contains(key)
                    || request
                        .spec
                        .entries
                        .get(key)
                        .is_some_and(|e| matches!(e.kind, EntryKind::Component))
                    || added_motor,
                "unknown component interface binding"
            );
        }
    }
    let removed: std::collections::BTreeSet<_> = request.spec.removed_components.iter().collect();
    ensure!(
        removed.len() == request.spec.removed_components.len()
            && removed
                .iter()
                .all(|id| keys.contains(*id) && !id.starts_with("appearance:")),
        "invalid or duplicate removed component"
    );
    ensure!(
        removed
            .iter()
            .all(|id| !request.spec.parts.contains_key(*id)),
        "removed component cannot retain model associations"
    );
    ensure!(
        request.spec.entries.len() <= 128,
        "at most 128 custom entries"
    );
    for (id, entry) in &request.spec.entries {
        let prefix = match entry.kind {
            EntryKind::Component => "component:",
            EntryKind::Appearance => "appearance:",
        };
        let suffix = id
            .strip_prefix(prefix)
            .context("entry kind does not match id")?;
        ensure!(
            !suffix.is_empty()
                && suffix.len() <= 64
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && !keys.contains(id),
            "invalid or reserved entry id"
        );
        ensure!(
            !entry.name.trim().is_empty() && entry.name.chars().count() <= 64,
            "invalid entry name"
        );
        keys.insert(id.clone());
    }
    ensure!(
        request.spec.parts.len() <= keys.len(),
        "too many part associations"
    );
    for (key, nodes) in &request.spec.parts {
        ensure!(keys.contains(key), "unknown component or appearance entry");
        ensure!(
            nodes.len() <= 4096
                && nodes
                    .iter()
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    == nodes.len(),
            "invalid or duplicate model parts"
        );
    }
    let mut definition = base.clone();
    apply_spec(&mut definition, &request.spec, proto)?;
    let mounted = crate::cameras::inject(&std::fs::read_to_string(proto)?, &request.spec)?;
    let mounted = crate::lidars::inject(&mounted, &request.spec)?;
    if std::fs::read_to_string(proto)? == crate::project::robot_directory::EMPTY_PROTO {
        ensure!(
            mounted == crate::project::robot_directory::EMPTY_PROTO,
            "configure robot model before adding physical sensors"
        );
        ensure!(
            request.spec.parts.values().all(Vec::is_empty) && request.spec.mesh_colors.is_empty(),
            "empty robot has no selectable meshes"
        );
        // Geometry-free authoring still supports independent configuration snapshots.
        let text = std::fs::read_to_string(proto)?;
        let mut bytes = text.as_bytes().to_vec();
        bytes.extend(serde_json::to_vec(&request.spec)?);
        return Ok(Variant {
            id: id.into(),
            revision: fingerprint(&bytes),
            spec: request.spec,
            prototype: "EmptyRobot.proto".into(),
            visual: None,
        });
    }
    let mut manifest = preview(proto)?.context("PROTO has no editable generated preview")?;
    crate::model_preview::verify(proto)?;
    remove_geometry_revision(&mut manifest["visual"]);
    let stem = format!(
        "ArenaVariant{}",
        arena_robot_runtime::generation().replace('-', "")
    );
    if drive_copy(&all[0], &request.spec)? {
        // A database import can carry its own visual metadata. Re-derive the
        // default from the verified source before endorsing a shared GLB.
        let mut default = base_variant(proto, base)?;
        let mut verified = default.revision == all[0].revision
            && default.prototype == all[0].prototype
            && default
                .visual
                .as_ref()
                .zip(all[0].visual.as_ref())
                .is_some_and(|(a, b)| same_asset(a, b))
            && drive_copy(&default, &request.spec)?;
        if !verified
            && let Some(registration) = registration
            && registration.matches(&all[0], &default)?
        {
            default = registration.projected_default();
            verified = true;
        }
        if verified {
            let text = recolor(&std::fs::read_to_string(proto)?, &BTreeMap::new(), &stem)?;
            let glb_fingerprint = manifest["glb_fingerprint"]
                .as_str()
                .context("missing GLB fingerprint")?;
            let revision = variant_revision(&text, &request.spec, glb_fingerprint)?;
            manifest["visual"] = drive_visual(&default, &revision)?;
            return write_variant(proto, id, request.spec, &stem, &text, manifest, revision);
        }
    }
    let original = std::fs::read(asset_path(
        manifest["visual"]["url"]
            .as_str()
            .context("missing preview URL")?,
    )?)?;
    let (mut gltf, original_tail) = glb(&original)?;
    ensure!(original_tail.len() >= 8, "missing GLB binary chunk");
    let bin_length = u32::from_le_bytes(original_tail[..4].try_into()?) as usize;
    ensure!(
        original_tail.len() >= 8 + bin_length,
        "invalid GLB binary chunk"
    );
    let mut bin = original_tail[8..8 + bin_length].to_vec();
    let old_url = manifest["visual"]["url"].as_str().unwrap().to_owned();
    // STEP models may have no precomputed edge overlay. Keep a partial pair an error.
    let edge_file = asset_path(&old_url.replace(".glb", "-edges.bin"))?;
    let edge_index = asset_path(&old_url.replace(".glb", "-edges.json"))?;
    let (mut edge_bytes, mut edges): (Vec<u8>, Value) =
        if edge_file.try_exists()? || edge_index.try_exists()? {
            (
                std::fs::read(edge_file)?,
                serde_json::from_slice(&std::fs::read(edge_index)?)?,
            )
        } else {
            (Vec::new(), json!({}))
        };
    let added = crate::lidar_visuals::append(
        &mut gltf,
        &mut bin,
        &std::fs::read_to_string(proto)?,
        &request.spec,
        edge_bytes.len(),
    )?;
    edge_bytes.extend(added.edge_bytes);
    for (name, value) in added.edges {
        edges[name] = value;
    }
    if added.shapes > 0 {
        manifest["shape_count"] =
            json!(manifest["shape_count"].as_u64().unwrap_or(0) + added.shapes as u64);
        manifest["visual"]["triangles"] =
            json!(manifest["visual"]["triangles"].as_u64().unwrap_or(0) + 12 * added.shapes as u64);
        for point in added.bounds {
            for k in 0..3 {
                let low = manifest["bounds_m"][0][k].as_f64().unwrap_or(point[k]);
                let high = manifest["bounds_m"][1][k].as_f64().unwrap_or(point[k]);
                manifest["bounds_m"][0][k] = json!(low.min(point[k]));
                manifest["bounds_m"][1][k] = json!(high.max(point[k]));
            }
        }
        manifest["visual"]["nodes"] = json!(parts(&gltf).keys().collect::<Vec<_>>());
    }
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let mut tail = Vec::new();
    tail.extend((bin.len() as u32).to_le_bytes());
    tail.extend(0x004e4942u32.to_le_bytes());
    tail.extend(bin);
    let groups = parts(&gltf);
    let mesh_names: std::collections::BTreeSet<_> = groups.values().flatten().cloned().collect();
    for nodes in request.spec.parts.values() {
        ensure!(
            nodes.iter().all(|n| mesh_names.contains(n)),
            "unknown model mesh"
        );
    }
    ensure!(
        request
            .spec
            .mesh_colors
            .keys()
            .all(|n| mesh_names.contains(n)),
        "unknown appearance mesh"
    );
    manifest["visual"]["part_meshes"] = json!(groups);

    let mut shape_colors = BTreeMap::new();
    for (part, color) in &request.spec.colors {
        let color = rgb(color)?;
        for shape in &groups[part] {
            shape_colors.insert(shape.clone(), color);
        }
    }
    for (mesh, color) in &request.spec.mesh_colors {
        shape_colors.insert(mesh.clone(), rgb(color)?);
    }
    for material in gltf["materials"]
        .as_array_mut()
        .context("missing materials")?
    {
        if let Some(color) = material["name"].as_str().and_then(|n| shape_colors.get(n)) {
            material["pbrMetallicRoughness"]["baseColorFactor"] =
                json!([color[0], color[1], color[2], 1.]);
        }
    }
    let mut js = serde_json::to_vec(&gltf)?;
    while !js.len().is_multiple_of(4) {
        js.push(b' ');
    }
    let length = 20 + js.len() + tail.len();
    let mut bytes = Vec::with_capacity(length);
    bytes.extend(b"glTF");
    bytes.extend(2u32.to_le_bytes());
    bytes.extend((length as u32).to_le_bytes());
    bytes.extend((js.len() as u32).to_le_bytes());
    bytes.extend(0x4e4f534au32.to_le_bytes());
    bytes.extend(js);
    bytes.extend(tail);
    let asset_name = format!("variant-{}.glb", fingerprint(&bytes));
    publish_asset(&asset_name, &bytes)?;
    publish_asset(&asset_name.replace(".glb", "-edges.bin"), &edge_bytes)?;
    publish_asset(
        &asset_name.replace(".glb", "-edges.json"),
        &serde_json::to_vec(&edges)?,
    )?;
    let text = recolor(&mounted, &shape_colors, &stem)?;
    let glb_fingerprint = fingerprint(&bytes);
    let revision = variant_revision(&text, &request.spec, &glb_fingerprint)?;
    manifest["glb_fingerprint"] = json!(glb_fingerprint);
    manifest.as_object_mut().unwrap().remove("glb_sha256");
    manifest["visual"]
        .as_object_mut()
        .unwrap()
        .remove("source_sha256");
    manifest["visual"]["url"] = json!(format!("/assets/robots/{asset_name}"));
    write_variant(proto, id, request.spec, &stem, &text, manifest, revision)
}

fn variant_revision(text: &str, spec: &Spec, glb_fingerprint: &str) -> Result<String> {
    let mut revision_bytes = text.as_bytes().to_vec();
    revision_bytes.extend(serde_json::to_vec(spec)?);
    revision_bytes.extend(glb_fingerprint.as_bytes());
    Ok(fingerprint(&revision_bytes))
}

fn write_variant(
    proto: &Path,
    id: &str,
    spec: Spec,
    stem: &str,
    text: &str,
    mut manifest: Value,
    revision: String,
) -> Result<Variant> {
    let prototype = format!("{stem}.proto");
    let path = proto.parent().unwrap().join(&prototype);
    manifest["prototype_fingerprint"] = json!(fingerprint(text.as_bytes()));
    manifest.as_object_mut().unwrap().remove("prototype_sha256");
    manifest["model_revision"] = json!(revision);
    manifest["visual"]["model_revision"] = json!(revision);
    std::fs::write(&path, text)?;
    std::fs::write(
        path.with_extension("editor.json"),
        serde_json::to_vec_pretty(&manifest)?,
    )?;
    let variant = Variant {
        id: id.into(),
        revision,
        spec,
        prototype,
        visual: Some(manifest["visual"].clone()),
    };
    Ok(variant)
}
pub fn save(proto: &Path, base: &RobotDefinition, id: &str, request: Save) -> Result<Variant> {
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(index_path(proto, base).with_extension("lock"))?;
    use std::os::fd::AsRawFd;
    ensure!(
        unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } == 0,
        "cannot lock variant index"
    );
    let all = list(proto, base)?;
    let variant = generate(proto, base, id, request, &all)?;
    let mut index = index(proto, base)?;
    if let Some(old) = index.variants.iter().find(|v| v.id == id).cloned() {
        index.history.push(old);
    }
    index.variants.retain(|v| v.id != id);
    index.variants.push(variant.clone());
    let pending = index_path(proto, base).with_extension("pending");
    std::fs::write(&pending, serde_json::to_vec_pretty(&index)?)?;
    std::fs::rename(pending, index_path(proto, base))?;
    Ok(variant)
}
/// Resolve hardware for persistence without executing or reading historical program launch files.
pub(crate) fn hardware_snapshot(base: &RobotDefinition, spec: &Spec) -> Result<RobotDefinition> {
    let mut d = base.clone();
    if let Some(h) = &mut d.hardware {
        for m in &spec.device_models {
            h.models.retain(|old| old.name != m.name);
            h.models.push(m.clone());
        }
    }
    apply_motors(&mut d, spec)?;
    remove_components(&mut d, &spec.removed_components)?;
    apply_entries(&mut d, &spec.entries)?;
    if let Some(i) = &spec.interfaces {
        let mut i = i.clone();
        i.programs.clear();
        i.apply(&mut d)?;
    }
    Ok(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drive_base() -> (RobotDefinition, Spec) {
        let robot = serde_json::from_value(json!({
            "config_version":1,"id":"arm","programs":[],"can_buses":["can0"],
            "model":{"prototype":"arm.proto"},
            "hardware":{"devices":{"schema_version":1,"command_timeout_ms":50,
                "sample_timeout_ms":50, "motors":[{
                    "name":"elbow","joint":"joint","model":"DM_J4310","bus":"can0","id":3,
                    "ratio":0.5,"direction":-1,"encoder_offset_rad":-3.0,
                    "protocol_config":{"master_id":21,"dm_queries":true,"mit":true,
                        "timeout_ticks":2000,"position_range_rad":12.5,"velocity_range_rad_s":30.0}
                }]}}
        }))
        .unwrap();
        let spec = serde_json::from_value(json!({
            "name":"arm","colors":{},"motors":{"elbow":"DM_J4310"}
        }))
        .unwrap();
        (robot, spec)
    }

    #[test]
    fn drive_overrides_match_runtime_and_frozen_hardware() {
        let (base, mut spec) = drive_base();
        assert_eq!(
            serde_json::to_string(&spec).unwrap(),
            r#"{"name":"arm","colors":{},"motors":{"elbow":"DM_J4310"}}"#
        );
        assert_eq!(
            json!(crate::catalog::motors(&base)[0].drive),
            json!({"control_mode":"mit"})
        );
        spec.component_names
            .insert("motor:elbow".into(), "Changed label".into());
        let drive = json!({"control_mode":"position_force",
            "servo":{"position_kp":15.0,"velocity_ki":0.0,"deceleration_rad_s2":110.0}});
        spec.motor_drives.insert(
            "elbow".into(),
            serde_json::from_value(drive.clone()).unwrap(),
        );
        let frozen = hardware_snapshot(&base, &spec).unwrap();
        let mut runtime = base.clone();
        apply_spec(&mut runtime, &spec, Path::new("arm.proto")).unwrap();
        assert_eq!(json!(runtime.hardware), json!(frozen.hardware));
        let original = &base.hardware.as_ref().unwrap().devices.motors[0];
        let selected = &runtime.hardware.as_ref().unwrap().devices.motors[0];
        assert_eq!(selected.protocol_config, original.protocol_config);
        assert_eq!(json!(selected.drive), drive);
        assert_eq!(
            json!(crate::catalog::motors(&frozen)),
            json!([{
                "name":"elbow","joint":"joint","model":"DM_J4310","bus":"can0","id":3,
                "feedback":{"master_id":21,"position_range_rad":12.5,"velocity_range_rad_s":30.0},
                "drive":drive
            }])
        );
        // Removing the knob values must also remove an inherited servo block.
        spec.motor_drives.insert(
            "elbow".into(),
            serde_json::from_value(json!({"control_mode":"velocity"})).unwrap(),
        );
        let cleared = hardware_snapshot(&frozen, &spec).unwrap();
        let motor = &cleared.hardware.as_ref().unwrap().devices.motors[0];
        assert_eq!(motor.protocol_config, original.protocol_config);
        assert_eq!(json!(motor.drive), json!({"control_mode":"velocity"}));

        // An omitted override restores a native base drive or the legacy
        // protocol default, without synthesizing a new drive field.
        spec.motor_drives.clear();
        let inherited = hardware_snapshot(&frozen, &spec).unwrap();
        assert_eq!(json!(inherited.hardware), json!(frozen.hardware));
        let legacy = hardware_snapshot(&base, &spec).unwrap();
        assert_eq!(json!(legacy.hardware), json!(base.hardware));
        assert!(json!(original).get("drive").is_none());
        assert_eq!(
            json!(crate::catalog::motors(&legacy)[0].drive),
            json!({"control_mode":"mit"})
        );
    }

    #[test]
    fn drive_overrides_cannot_target_unknown_removed_or_incompatible_motors() {
        let (base, mut spec) = drive_base();
        let settings = serde_json::from_value(json!({"control_mode":"velocity"})).unwrap();
        for name in ["missing", "motor:elbow"] {
            spec.motor_drives = BTreeMap::from([(name.into(), settings)]);
            assert!(hardware_snapshot(&base, &spec).is_err());
        }
        spec.motor_drives = BTreeMap::from([("elbow".into(), settings)]);
        spec.removed_components.push("motor:elbow".into());
        assert!(hardware_snapshot(&base, &spec).is_err());
        spec.removed_components.clear();
        for model in ["J6006", "DJI_M2006", "unknown"] {
            spec.motors.insert("elbow".into(), model.into());
            assert!(hardware_snapshot(&base, &spec).is_err());
        }
        let mut custom = arena_devices::builtin_models()
            .into_iter()
            .find(|m| m.name == "DM_J4310")
            .unwrap();
        custom.name = "custom_drive".into();
        spec.motors.insert("elbow".into(), custom.name.clone());
        spec.device_models = vec![custom];
        let custom = hardware_snapshot(&base, &spec).unwrap();
        assert_eq!(crate::catalog::motors(&custom)[0].drive, Some(settings));
    }

    #[test]
    fn drive_overrides_reject_unpublished_fields_and_invalid_loop_parameters() {
        let (base, spec) = drive_base();
        for invalid in [
            json!({}),
            json!({"control_mode":"pid"}),
            json!({"control_mode":"velocity","master_id":8}),
            json!({"control_mode":"mit","mit":true}),
            json!({"control_mode":"velocity","servo":{"private":1}}),
            json!({"control_mode":"velocity","servo":{"velocity_kp":0.0}}),
            json!({"control_mode":"position_velocity","servo":{"position_ki":-1.0}}),
            json!({"control_mode":"position_force","servo":{"position_kp":10001.0}}),
            json!({"control_mode":"velocity","servo":{"acceleration_rad_s2":100001.0}}),
            json!({"control_mode":"velocity","servo":{"deceleration_rad_s2":0.0}}),
        ] {
            let mut document = json!(spec);
            document["motor_drives"] = json!({"elbow":invalid});
            if let Ok(parsed) = serde_json::from_value::<Spec>(document) {
                assert!(
                    hardware_snapshot(&base, &parsed).is_err(),
                    "accepted {invalid}"
                );
            }
        }
    }

    #[test]
    fn registered_heavy_requires_the_matching_deployment_and_can_configuration() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        for (file, version, revision, geometry) in [
            (
                "assembly27-1.0.6.json",
                "1.0.6",
                "21bba6a2452a45a8",
                "ae2fcd2172e49a2f",
            ),
            (
                "assembly27.json",
                "1.0.7",
                "2268a22200bb8bbb",
                "62d44df22a55a98a",
            ),
        ] {
            let source: RobotDefinition = serde_json::from_slice(
                &std::fs::read(root.join("configs/robots").join(file)).unwrap(),
            )
            .unwrap();
            let proto = root
                .join("assets/robots/assembly27")
                .join(version)
                .join("model/Heavy.proto");
            let manifest = preview(&proto).unwrap().unwrap();
            assert_eq!(manifest["model_revision"], geometry);
            assert_eq!(
                manifest["prototype_fingerprint"],
                fingerprint(&std::fs::read(&proto).unwrap())
            );
            let mut frozen = source.clone();
            let motors = &mut frozen.hardware.as_mut().unwrap().devices.motors;
            let mut visual = manifest["visual"].clone();
            let mut spec = drive_base().1;
            spec.name = "默认配置".into();
            spec.motors.clear();
            for m in motors.iter_mut() {
                spec.motors.insert(m.name.clone(), m.model.clone());
                // This unit fixture uses the shipped PROTO, component names,
                // linkage overrides and motors without downloading large GLBs.
                visual["part_meshes"][&m.joint] = json!([m.joint]);
                if version == "1.0.6" && m.bus == "can0" {
                    m.ratio = 1.;
                    m.direction = 1;
                    m.encoder_offset_rad = 0.;
                    m.protocol_config = json!({"master_id": 16 + m.id});
                }
            }
            motors.reverse();
            let source_variant = Variant {
                id: "default".into(),
                revision: geometry.into(),
                spec,
                prototype: "Heavy.proto".into(),
                visual: Some(visual),
            };
            let mut default = registered_variant(&proto, &source, source_variant.clone()).unwrap();
            default.revision = revision.into();
            default.visual.as_mut().unwrap()["model_revision"] = json!(revision);
            assert_eq!(default.spec.parts.len(), 12);
            assert_eq!(default.spec.component_names.len(), 8);
            let assets = Arc::new(DeploymentAssets {
                prototype: proto.clone(),
                model: asset_path(manifest["visual"]["url"].as_str().unwrap()).unwrap(),
                manifest,
                definition: geometry_definition(&source).unwrap(),
                base: source_variant,
            });
            let check = |robot: &RobotDefinition, v: &Variant| {
                registration_candidate(&proto, &source, robot, v, assets.clone()).unwrap()
            };
            let verified = check(&frozen, &default).unwrap();
            let projected = verified.projected_default();
            assert_eq!(
                projected.visual.as_ref().unwrap()["geometry_revision"],
                geometry
            );
            let mut copy = projected.spec.clone();
            copy.name = "Copy".into();
            assert!(drive_copy(&projected, &copy).unwrap());
            copy.motor_drives
                .insert("arm_left_base_motor".into(), Default::default());
            assert!(drive_copy(&projected, &copy).unwrap());
            let visual = drive_visual(&projected, "copy").unwrap();
            assert_eq!(visual["model_revision"], "copy");
            assert_eq!(visual["geometry_revision"], geometry);
            copy.component_names.clear();
            assert!(!drive_copy(&projected, &copy).unwrap());
            let mut forged = default.clone();
            forged.spec.parts.clear();
            assert!(check(&frozen, &forged).is_none());
            let mut forged = default.clone();
            forged.revision = "unknown".into();
            forged.visual.as_mut().unwrap()["model_revision"] = json!("unknown");
            assert!(check(&frozen, &forged).is_none());
            let mut forged = default.clone();
            forged.visual.as_mut().unwrap()["source_sha256"] = json!("other");
            assert!(check(&frozen, &forged).is_none());
            frozen.hardware.as_mut().unwrap().devices.motors[0].protocol_config["master_id"] =
                json!(42);
            assert!(check(&frozen, &default).is_none());
        }
    }

    #[test]
    fn sibling_projects_reuse_assets_but_recheck_their_hardware_and_default() {
        let id = arena_robot_runtime::generation();
        let root = std::env::temp_dir().join(&id);
        std::fs::create_dir(&root).unwrap();
        let proto = root.join("Arm.proto");
        let original = "PROTO Arm [] { Robot { children [] } }";
        std::fs::write(&proto, original).unwrap();
        let url = format!("/assets/robots/registration-{id}.glb");
        let path = asset_path(&url).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let glb = b"glTF\x02\0\0\0\x18\0\0\0\x04\0\0\0JSON{}  ";
        std::fs::write(&path, glb).unwrap();
        let mut manifest = json!({
            "prototype_fingerprint":fingerprint(original.as_bytes()), "mesh_fingerprints":{},
            "glb_fingerprint":fingerprint(glb), "model_revision":"geometry",
            "visual":{"url":url,"model_revision":"geometry","source_sha256":"a".repeat(64)}
        });
        let editor = proto.with_extension("editor.json");
        std::fs::write(&editor, manifest.to_string()).unwrap();
        let source = drive_base().0;
        let base = base_variant(&proto, &source).unwrap();
        let default = registered_variant(&proto, &source, base).unwrap();
        let first = registered_geometry(&proto, &source, &source, &default, None)
            .unwrap()
            .unwrap();
        let open = |path: &Path, robot: &RobotDefinition, frozen: &RobotDefinition, v: &Variant| {
            registered_geometry(path, robot, frozen, v, Some(&first))
        };
        let next = open(&proto, &source, &source, &default).unwrap().unwrap();
        assert!(Arc::ptr_eq(&first.assets, &next.assets));

        let mut changed = source.clone();
        changed.hardware.as_mut().unwrap().devices.motors[0].id = 4;
        assert!(open(&proto, &source, &changed, &default).unwrap().is_none());
        let mut edited = default.clone();
        edited.spec.name.push_str(" edited");
        assert!(open(&proto, &source, &source, &edited).unwrap().is_none());

        // The registration hash does not include the robot ID or the folder.
        // Even byte-identical assets in different deployments start cold.
        let mut other = source.clone();
        other.id = "another".into();
        let renamed = open(&proto, &other, &other, &default).unwrap().unwrap();
        assert!(!Arc::ptr_eq(&first.assets, &renamed.assets));
        let second = root.join("another/Arm.proto");
        std::fs::create_dir(second.parent().unwrap()).unwrap();
        std::fs::copy(&proto, &second).unwrap();
        std::fs::copy(&editor, second.with_extension("editor.json")).unwrap();
        let moved = open(&second, &source, &source, &default).unwrap().unwrap();
        assert!(!Arc::ptr_eq(&first.assets, &moved.assets));
        manifest["mesh_fingerprints"]["missing.obj"] = json!("invalid");
        std::fs::write(&editor, manifest.to_string()).unwrap();
        assert!(open(&proto, &source, &source, &default).is_err());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_verified_parameter_copies_share_the_original_geometry() {
        let root = std::env::temp_dir().join(arena_robot_runtime::generation());
        std::fs::create_dir(&root).unwrap();
        let proto = root.join("Arm.proto");
        let original = "PROTO Arm [] { Robot { children [] } }";
        std::fs::write(&proto, original).unwrap();
        let default = Variant {
            id: "default".into(),
            revision: "geometry".into(),
            spec: drive_base().1,
            prototype: "Arm.proto".into(),
            visual: Some(json!({"url":"/assets/robots/arm.glb","model_revision":"geometry"})),
        };
        let manifest = json!({"glb_fingerprint":"model","visual":default.visual});
        std::fs::write(proto.with_extension("editor.json"), manifest.to_string()).unwrap();
        let mut spec = default.spec.clone();
        spec.name = "Edited".into();
        spec.motor_drives.insert(
            "elbow".into(),
            serde_json::from_value(json!({"control_mode":"position_force"})).unwrap(),
        );
        let stem = "ArenaVariant1";
        let expected = recolor(original, &BTreeMap::new(), stem).unwrap();
        let revision = variant_revision(&expected, &spec, "model").unwrap();
        let mut manifest = manifest;
        manifest["visual"] = drive_visual(&default, &revision).unwrap();
        let mut copy =
            write_variant(&proto, "drive", spec, stem, &expected, manifest, revision).unwrap();
        verify_geometry_revision(&proto, &default, &mut copy).unwrap();
        let mut other = copy.clone();
        other.spec.motor_drives.insert(
            "elbow".into(),
            serde_json::from_value(json!({"control_mode":"velocity"})).unwrap(),
        );
        assert_ne!(
            variant_revision(&expected, &other.spec, "model").unwrap(),
            copy.revision
        );
        assert!(verify_geometry_revision(&proto, &default, &mut other).is_err());
        let mut forged = copy.clone();
        forged.visual.as_mut().unwrap()["url"] = json!("/assets/robots/other.glb");
        assert!(verify_geometry_revision(&proto, &default, &mut forged).is_err());
        for field in ["geometry_revision", "model_revision", "source_sha256"] {
            let mut forged = copy.clone();
            forged.visual.as_mut().unwrap()[field] = json!("other");
            assert!(verify_geometry_revision(&proto, &default, &mut forged).is_err());
        }
        let mut modified = copy.clone();
        modified
            .spec
            .motors
            .insert("elbow".into(), "DM_J4340".into());
        assert!(!drive_copy(&default, &modified.spec).unwrap());
        std::fs::write(
            root.join(&copy.prototype),
            expected.replace("children []", "children [ Solid {} ]"),
        )
        .unwrap();
        assert!(verify_geometry_revision(&proto, &default, &mut copy).is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn generated_meshes_have_editable_shape_names() {
        let dir =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/robots/assembly27/1.0.7");
        let data: Value =
            serde_json::from_slice(&std::fs::read(dir.join("detachable.json")).unwrap()).unwrap();
        let mut colors = BTreeMap::new();
        for (part, instances) in data["groups"].as_object().unwrap() {
            for id in instances.as_array().unwrap() {
                colors.insert(format!("{part}_instance_{id}_visual"), [0.1, 0.2, 0.3]);
            }
        }
        let source = std::fs::read_to_string(dir.join("model/Heavy.proto")).unwrap();
        let out = recolor(&source, &colors, "Rebuilt").unwrap();
        assert_eq!(out.matches("baseColor 0.1 0.2 0.3").count(), colors.len());
    }

    #[test]
    fn first_motor_on_anonymous_model_without_robot_config() {
        let proto = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../assets/robots/infantry/model/Infantry.proto");
        let mut cfg: RobotDefinition = serde_json::from_value(json!({
            "config_version":1,"id":"anonymous","version":"1.0.0","programs":[],
            "model":{"prototype":proto},"hardware":{"devices":{"schema_version":1,
            "motors":[],"command_timeout_ms":50,"sample_timeout_ms":50}}
        }))
        .unwrap();
        let spec: Spec = serde_json::from_value(json!({
            "name":"first","colors":{},"motors":{},
            "interfaces":{"can":[{"name":"can0","bitrate":1000000}],
              "components":{"motor:drive":{"interface":"can0","address":1}}},
            "entries":{"component:drive":{"kind":"component","component_type":"motor","name":"drive",
                "motor":{"name":"drive","model":"DJI_M3508","bus":"can0","id":1,"joint":"wheel_fl"}}}
        })).unwrap();
        apply_spec(&mut cfg, &spec, &proto).unwrap();
        let restored: RobotDefinition =
            serde_json::from_slice(&serde_json::to_vec(&cfg).unwrap()).unwrap();
        restored.validate_authoring().unwrap();
        let devices = restored.hardware.unwrap().devices;
        assert_eq!(devices.joints, ["wheel_fl"]);
        assert_eq!(devices.motors[0].joint, "wheel_fl");
    }

    #[test]
    fn new_motor_binds_only_to_verified_model_drive() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../configs/robots");
        let mut cfg: RobotDefinition =
            serde_json::from_slice(&std::fs::read(dir.join("infantry.json")).unwrap()).unwrap();
        let proto = dir.join(&cfg.model.prototype);
        for mount in &mut cfg.read_only_mounts {
            // The binding test only validates this mount. It never launches a controller.
            mount.source = if mount.target == Path::new("/opt/robot/native/roboctrl") {
                std::env::current_exe().unwrap()
            } else {
                dir.join(&mount.source)
            };
        }
        let devices = &mut cfg.hardware.as_mut().unwrap().devices;
        let motor = devices.motors.pop().unwrap();
        devices.joints.retain(|j| *j != motor.joint);
        let motors: BTreeMap<_, _> = devices.motors.iter().map(|m| (&m.name, &m.model)).collect();
        let mut spec:Spec=serde_json::from_value(json!({"name":"test","colors":{},"motors":motors,
            "entries":{"component:test":{"kind":"component","component_type":"motor","name":"test","motor":motor}}})).unwrap();
        let mut valid = cfg.clone();
        apply_spec(&mut valid, &spec, &proto).unwrap();
        assert_eq!(
            valid.hardware.unwrap().devices.joints.last(),
            Some(&motor.joint)
        );
        spec.entries
            .get_mut("component:test")
            .unwrap()
            .motor
            .as_mut()
            .unwrap()
            .joint = "fabricated".into();
        assert!(apply_spec(&mut cfg, &spec, &proto).is_err());
    }

    // 改色必须保留物理数据和注释，且拒绝预览中不存在的Shape。
    #[test]
    fn color_patch_preserves_unrelated_proto_bytes() {
        let source = "# header\nPROTO Base [] { Robot { children [ DEF BODY Shape { appearance PBRAppearance { baseColor 0.1 0.2 0.3 roughness 0.4 } } ] physics Physics { mass 10 } } }";
        let colors = BTreeMap::from([("BODY".into(), [1., 0., 0.])]);
        let output = recolor(source, &colors, "Copy").unwrap();
        assert_eq!(
            output,
            source
                .replace("PROTO Base", "PROTO Copy")
                .replace("baseColor 0.1 0.2 0.3", "baseColor 1 0 0")
        );
        assert!(
            recolor(
                source,
                &BTreeMap::from([("WRONG".into(), [1., 0., 0.])]),
                "Copy"
            )
            .is_err()
        );
        assert!(rgb("#zz0000").is_err());
    }
}

//! Versioned files are resolved relative to their own location, never the CLI cwd.
mod interfaces;
mod project;
pub use interfaces::{
    CanInterface, Connection, InterfaceConfiguration, NetworkEndpoint, SerialInterface,
};
mod scene_object;
pub mod transform;
use anyhow::{Context, Result, bail, ensure};
use arena_core::{
    API_VERSION, CONFIG_VERSION, RobotStatus, RuntimeStatus, ScenePhase, SceneStatus,
};
pub use project::{Library, LibraryRobot, Project, RobotDependency};
pub use scene_object::{Geometry, SceneObject, validate_objects};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::SocketAddr,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Platform {
    pub config_version: u32,
    pub manager_bind: SocketAddr,
    /// Migrated projects must never silently reopen stale JSON when credentials are absent.
    #[serde(default)]
    pub require_database: bool,
    /// Database directory selector and host-local bindings; contains no business directory.
    #[serde(default)]
    pub catalog: Option<CatalogDeployment>,
    #[serde(default)]
    pub scene: PathBuf,
    #[serde(default)]
    pub project: Option<PathBuf>,
    #[serde(default)]
    pub libraries: BTreeMap<String, PathBuf>,
    #[serde(default)]
    pub webots: Option<WebotsSettings>,
    /// Host-local requests by scene instance and program, never robot hardware overrides.
    #[serde(default)]
    pub scheduling: BTreeMap<String, BTreeMap<String, ProgramScheduling>>,
}

pub type InstanceProgramEnvironment = BTreeMap<String, BTreeMap<String, String>>;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogDeployment {
    pub project: String,
    /// Key is library/robot:version; values are private deployment definitions.
    pub robots: BTreeMap<String, PathBuf>,
    #[serde(default)]
    pub worlds: BTreeMap<String, PathBuf>,
    /// Host-only per-scene instance environment overrides; never part of public catalog storage.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub environment: BTreeMap<String, BTreeMap<String, InstanceProgramEnvironment>>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SchedulingMode {
    #[default]
    Normal,
    Auto,
    Realtime,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProgramScheduling {
    pub mode: SchedulingMode,
    #[serde(default = "realtime_priority")]
    pub priority: u32,
    #[serde(default)]
    pub cpu_affinity: Vec<usize>,
}
fn realtime_priority() -> u32 {
    10
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WebotsSettings {
    pub executable: PathBuf,
    pub controller: PathBuf,
    #[serde(default)]
    pub headless: bool,
    #[serde(default = "physics_timeout")]
    pub startup_timeout_ms: u64,
}
fn physics_timeout() -> u64 {
    60_000
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Scene {
    /// Wheel rolling resistance (ODE rho); None uses the simulation default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ground_rolling_resistance: Option<f64>,
    /// Override wheel-ground traction along the driven direction; None uses robot defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ground_friction: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub objects: Vec<SceneObject>,
    pub config_version: u32,
    pub id: String,
    pub robots: Vec<RobotInstance>,
    #[serde(default)]
    pub world: Option<PathBuf>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RobotInstance {
    pub id: String,
    #[serde(default)]
    pub definition: PathBuf,
    #[serde(default)]
    pub robot: Option<String>,
    #[serde(default)]
    pub programs: Option<Vec<String>>,
    #[serde(default)]
    pub program_environment: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default)]
    pub translation_m: [f64; 3],
    #[serde(default)]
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
}

/// Channel layout understood by the operator panel. Independent of model identity.
#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OperatorProfile {
    ChassisGimbal,
    DualArm,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RobotDefinition {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operator_profile: Option<OperatorProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interfaces: Option<InterfaceConfiguration>,
    pub config_version: u32,
    #[serde(default)]
    pub version: Option<String>,
    pub id: String,
    pub model: WebotsModel,
    #[serde(default)]
    pub can_buses: Vec<String>,
    #[serde(default)]
    pub serial_ports: Vec<String>,
    pub programs: Vec<Program>,
    #[serde(default)]
    pub read_only_mounts: Vec<ReadOnlyMount>,
    #[serde(default)]
    pub hardware: Option<arena_devices::link::HardwareDefinition>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReadOnlyMount {
    pub source: PathBuf,
    pub target: PathBuf,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WebotsModel {
    pub prototype: PathBuf,
    #[serde(default)]
    pub wheel_contacts: Vec<WheelContact>,
    #[serde(default)]
    pub diagnostic_position_device: Option<String>,
}

/// Mesh-ground anisotropy for declared wheel rigid bodies, in their cylinder-local frame.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WheelContact {
    pub body_def: String,
    pub friction: [f64; 2],
    pub slip: [f64; 2],
    /// Free roller direction relative to the projected cylinder axle (0 = omni).
    #[serde(default)]
    pub roller_angle_rad: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Program {
    /// Files declared by this program, mounted read-only inside its robot.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<ReadOnlyMount>,
    pub id: String,
    #[serde(default)]
    pub purpose: ProgramPurpose,
    #[serde(default)]
    pub execution: Execution,
    #[serde(default)]
    pub interfaces: Vec<String>,
    pub command: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub critical: bool,
    #[serde(default)]
    pub restart: RestartPolicy,
    #[serde(default)]
    pub environment: BTreeMap<String, String>,
    #[serde(default)]
    pub ready_file: Option<PathBuf>,
    #[serde(default = "startup_timeout")]
    pub startup_timeout_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProgramPurpose {
    Control,
    Vision,
    Navigation,
    #[default]
    Other,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Execution {
    #[default]
    Native,
    DockerImage {
        image: String,
    },
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum RestartPolicy {
    #[default]
    Never,
    OnFailure {
        max_retries: u32,
        backoff_ms: u64,
    },
}

#[derive(Debug, Clone)]
pub struct LoadedRobot {
    /// An immutable PROTO snapshot owns this program set; version-wide edits must not replace it.
    pub programs_pinned: bool,
    /// Full definition before scene selection and per-instance environment injection.
    pub source_definition: RobotDefinition,
    pub instance: RobotInstance,
    pub definition: RobotDefinition,
    pub prototype: PathBuf,
}

impl LoadedRobot {
    pub fn select_programs(&mut self) -> Result<()> {
        project::select_programs(&self.instance, &mut self.definition)
    }
}

#[derive(Debug, Clone)]
pub struct LoadedPlatform {
    pub source_path: PathBuf,
    pub platform: Platform,
    pub scene: Scene,
    pub robots: Vec<LoadedRobot>,
}

impl LoadedPlatform {
    pub fn with_programs(&self, overrides: &BTreeMap<String, Vec<Program>>) -> Result<Self> {
        let mut config = self.clone();
        for robot in &mut config.robots {
            let key = definition_key(&robot.definition.id, robot.definition.version.as_deref());
            if !robot.programs_pinned
                && let Some(programs) = overrides.get(&key)
            {
                robot.definition = robot.source_definition.clone();
                robot.definition.programs = programs.clone();
                if let Some(interfaces) = robot.definition.interfaces.clone() {
                    interfaces.apply_programs(&mut robot.definition)?;
                }
                robot.definition.validate()?;
                project::select_programs(&robot.instance, &mut robot.definition)?;
            }
            if let Some(policies) = config.platform.scheduling.get(&robot.instance.id) {
                for id in policies.keys() {
                    ensure!(
                        robot
                            .definition
                            .programs
                            .iter()
                            .any(|p| &p.id == id && matches!(p.execution, Execution::Native)),
                        "scheduling requires a declared native program"
                    );
                }
            }
        }
        Ok(config)
    }
}

fn startup_timeout() -> u64 {
    3000
}

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let data =
        std::fs::read(path).with_context(|| format!("read configuration {}", path.display()))?;
    serde_json::from_slice(&data).with_context(|| format!("parse configuration {}", path.display()))
}

fn version(value: u32, kind: &str) -> Result<()> {
    ensure!(
        value == CONFIG_VERSION,
        "{kind}: unsupported config_version {value}; expected {CONFIG_VERSION}"
    );
    Ok(())
}

fn name(value: &str, kind: &str) -> Result<()> {
    ensure!(
        !value.is_empty()
            && value.len() <= 64
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'),
        "{kind}: invalid identifier {value:?}"
    );
    Ok(())
}

fn relative_file(base: &Path, value: &Path) -> Result<PathBuf> {
    ensure!(!value.as_os_str().is_empty(), "empty file path");
    let path = base.join(value);
    ensure!(
        path.is_file(),
        "required file does not exist: {}",
        path.display()
    );
    path.canonicalize()
        .with_context(|| format!("resolve {}", path.display()))
}

impl RobotDefinition {
    pub fn validate(&self) -> Result<()> {
        self.validate_for(true)
    }
    /// Draft authoring allows no programs; runtime loading still requires a runnable definition.
    pub fn validate_authoring(&self) -> Result<()> {
        self.validate_for(false)
    }
    fn validate_for(&self, runnable: bool) -> Result<()> {
        version(self.config_version, "robot definition")?;
        name(&self.id, "robot definition")?;
        if let Some(value) = &self.version {
            project::robot_version(value)?;
        }
        ensure!(
            !runnable || !self.programs.is_empty(),
            "robot {}: at least one program is required",
            self.id
        );
        ensure!(
            self.programs.len() <= 64,
            "a robot supports at most 64 programs"
        );
        let mut wheel_bodies = BTreeSet::new();
        for contact in &self.model.wheel_contacts {
            ensure!(
                !contact.body_def.is_empty()
                    && contact
                        .body_def
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && wheel_bodies.insert(&contact.body_def),
                "invalid or duplicate wheel body DEF"
            );
            ensure!(
                contact
                    .friction
                    .iter()
                    .chain(&contact.slip)
                    .all(|v| v.is_finite() && *v >= 0.),
                "invalid wheel contact coefficients"
            );
            ensure!(
                contact.roller_angle_rad.is_finite()
                    && contact.roller_angle_rad.abs() <= std::f64::consts::FRAC_PI_2,
                "invalid wheel roller angle"
            );
        }
        if let Some(interfaces) = &self.interfaces {
            interfaces.validate()?;
            ensure!(
                interfaces
                    .can
                    .iter()
                    .map(|i| &i.name)
                    .eq(self.can_buses.iter())
                    && interfaces
                        .serial
                        .iter()
                        .map(|i| &i.name)
                        .eq(self.serial_ports.iter()),
                "interface declarations do not match runtime endpoints"
            );
        }
        let mut devices = BTreeSet::new();
        for device in self.can_buses.iter().chain(&self.serial_ports) {
            name(device, "device")?;
            ensure!(devices.insert(device), "duplicate device {device}");
        }
        for port in &self.serial_ports {
            ensure!(
                ![
                    "pts", "ptmx", "null", "zero", "random", "urandom", "tty", "shm", "fd",
                    "stdin", "stdout", "stderr", "core"
                ]
                .contains(&port.as_str()),
                "reserved serial port name {port}"
            );
        }
        for bus in &self.can_buses {
            ensure!(bus != "lo", "CAN interface cannot replace loopback");
            ensure!(
                bus.len() < 16,
                "CAN interface name exceeds Linux limit: {bus}"
            );
        }
        if let Some(hardware) = &self.hardware {
            ensure!(
                hardware.cameras.len() <= 4,
                "at most four active cameras per robot"
            );
            let mut sensor_names = BTreeSet::new();
            let mut sensor_devices = BTreeSet::new();
            for camera in &hardware.cameras {
                camera.validate()?;
                ensure!(
                    sensor_names.insert(&camera.name) && sensor_devices.insert(&camera.device),
                    "duplicate camera name or device"
                );
                ensure!(
                    self.interfaces
                        .as_ref()
                        .is_some_and(|i| i.network.iter().any(|n| n.name == camera.interface
                            && n.protocol == "tcp"
                            && n.address == camera.address
                            && n.port == camera.port)),
                    "camera requires its declared TCP interface"
                );
            }
            ensure!(
                hardware.lidars.len() <= 2,
                "at most two active MID360 sensors per robot"
            );
            for lidar in &hardware.lidars {
                lidar.validate()?;
                ensure!(
                    sensor_names.insert(&lidar.name) && sensor_devices.insert(&lidar.device),
                    "duplicate sensor name or device"
                );
                ensure!(
                    self.interfaces
                        .as_ref()
                        .is_some_and(|i| i.network.iter().any(|n| n.name == lidar.interface
                            && n.protocol == "tcp"
                            && n.address == lidar.address
                            && n.port == lidar.port)),
                    "lidar requires its declared TCP interface"
                );
            }
            hardware
                .devices
                .validate_with_registry(&hardware.registry()?)?;
            ensure!(
                hardware
                    .devices
                    .motors
                    .iter()
                    .all(|m| self.can_buses.contains(&m.bus)),
                "motor uses an undeclared CAN bus"
            );
            let mut hardware_names = BTreeSet::new();
            let mut imu_devices = BTreeSet::new();
            let mut imu_ports = BTreeSet::new();
            for imu in &hardware.imus {
                ensure!(
                    imu_ports.insert(&imu.serial_port),
                    "IMU wire format supports one IMU per serial port"
                );
                name(&imu.name, "IMU")?;
                ensure!(hardware_names.insert(&imu.name), "duplicate hardware name");
                ensure!(
                    self.serial_ports.contains(&imu.serial_port),
                    "IMU uses an undeclared serial port"
                );
                for device in [&imu.orientation_device, &imu.gyro_device] {
                    ensure!(
                        !device.trim().is_empty()
                            && !device.contains('\0')
                            && imu_devices.insert(device),
                        "empty or duplicate IMU device mapping"
                    );
                }
            }
            for remote in &hardware.remotes {
                name(&remote.name, "remote receiver")?;
                ensure!(
                    hardware_names.insert(&remote.name),
                    "duplicate hardware name"
                );
                ensure!(
                    self.serial_ports.contains(&remote.serial_port),
                    "remote uses an undeclared serial port"
                );
            }
            ensure!(
                hardware
                    .remotes
                    .iter()
                    .map(|r| &r.serial_port)
                    .collect::<BTreeSet<_>>()
                    .len()
                    == hardware.remotes.len(),
                "remote receivers cannot share a serial destination"
            );
        }
        for mount in self
            .read_only_mounts
            .iter()
            .chain(self.programs.iter().flat_map(|p| &p.files))
        {
            ensure!(mount.source.is_absolute(), "mount source must be absolute");
            ensure!(
                mount.target.starts_with("/opt/robot")
                    && mount.target != Path::new("/opt/robot")
                    && !mount
                        .target
                        .components()
                        .any(|p| matches!(p, std::path::Component::ParentDir)),
                "read-only mount target must be below /opt/robot without parent traversal"
            );
            let source = mount
                .source
                .canonicalize()
                .context("resolve read-only mount source")?;
            ensure!(
                source != Path::new("/")
                    && !["/dev", "/proc", "/sys", "/run"]
                        .iter()
                        .any(|root| source.starts_with(root)),
                "host device/system paths cannot be mounted"
            );
            ensure!(
                mount.source.exists(),
                "mount source does not exist: {}",
                mount.source.display()
            );
        }
        let mut mount_targets = BTreeSet::new();
        for mount in self
            .read_only_mounts
            .iter()
            .chain(self.programs.iter().flat_map(|p| &p.files))
        {
            ensure!(
                mount_targets.insert(&mount.target),
                "duplicate mount target {}",
                mount.target.display()
            );
        }
        let mut programs = BTreeMap::new();
        for program in &self.programs {
            name(&program.id, "program")?;
            ensure!(
                programs.insert(program.id.as_str(), program).is_none(),
                "duplicate program {}",
                program.id
            );
            ensure!(
                !program.command.is_empty() && !program.command[0].trim().is_empty(),
                "program {}: command is empty",
                program.id
            );
            ensure!(
                program.command.iter().all(|arg| !arg.contains('\0')),
                "program {}: command contains NUL",
                program.id
            );
            ensure!(
                Path::new(&program.command[0]).is_absolute(),
                "program {}: executable must be an absolute sandbox path",
                program.id
            );
            if let Execution::DockerImage { image } = &program.execution {
                ensure!(
                    !image.is_empty()
                        && image.len() <= 256
                        && !image.starts_with('-')
                        && image
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-/:@".contains(&b)),
                    "program {}: invalid Docker image reference",
                    program.id
                );
            }
            ensure!(
                program.interfaces.iter().all(|i| self.can_buses.contains(i)
                    || self.serial_ports.contains(i)
                    || self
                        .interfaces
                        .as_ref()
                        .is_some_and(|c| c.network.iter().any(|n| n.name == *i))),
                "program {}: unknown interface",
                program.id
            );
            ensure!(
                program.startup_timeout_ms > 0 && program.startup_timeout_ms <= 60_000,
                "program {}: startup_timeout_ms must be 1..60000",
                program.id
            );
            if let Some(path) = &program.ready_file {
                ensure!(
                    (path.starts_with("/work") || path.starts_with("/run"))
                        && path != Path::new("/work")
                        && path != Path::new("/run")
                        && path.file_name().is_some()
                        && !path
                            .components()
                            .any(|p| matches!(p, std::path::Component::ParentDir)),
                    "program {}: ready_file must be below /work or /run",
                    program.id
                );
            }
            ensure!(
                program
                    .environment
                    .iter()
                    .all(|(key, value)| !key.is_empty()
                        && !key.contains(['=', '\0'])
                        && !value.contains('\0')),
                "program {}: invalid environment",
                program.id
            );
            if let RestartPolicy::OnFailure {
                max_retries,
                backoff_ms,
            } = program.restart
            {
                ensure!(
                    max_retries > 0
                        && max_retries <= 1000
                        && backoff_ms > 0
                        && backoff_ms <= 60_000,
                    "program {}: restart requires positive max_retries <= 1000 and backoff_ms <= 60000",
                    program.id
                );
            }
        }
        // Validate a complete topological order without depending on declaration order.
        let mut resolved = BTreeSet::new();
        while resolved.len() < programs.len() {
            let before = resolved.len();
            for (id, program) in &programs {
                for dependency in &program.depends_on {
                    ensure!(
                        programs.contains_key(dependency.as_str()),
                        "program {id}: unknown dependency {dependency}"
                    );
                }
                if program
                    .depends_on
                    .iter()
                    .all(|dep| resolved.contains(dep.as_str()))
                {
                    resolved.insert(*id);
                }
            }
            if resolved.len() == before {
                bail!("robot {}: program dependency cycle", self.id);
            }
        }
        Ok(())
    }
}

pub fn load(path: impl AsRef<Path>) -> Result<LoadedPlatform> {
    load_scene(path, None, None)
}
/// Validate a selected project scene or a draft without writing source files.
pub fn load_scene(
    path: impl AsRef<Path>,
    selected: Option<&str>,
    draft: Option<Scene>,
) -> Result<LoadedPlatform> {
    load_scene_with_programs(path, selected, draft, &BTreeMap::new())
}

pub fn definition_key(id: &str, version: Option<&str>) -> String {
    format!("{}:{}", id, version.unwrap_or("unversioned"))
}

pub fn load_scene_with_programs(
    path: impl AsRef<Path>,
    selected: Option<&str>,
    draft: Option<Scene>,
    programs: &BTreeMap<String, Vec<Program>>,
) -> Result<LoadedPlatform> {
    let (platform_path, platform) = load_platform(path)?;
    ensure!(
        platform.catalog.is_none(),
        "database catalog configuration requires the runtime database loader"
    );
    let (scene_path, robot_references) =
        project::resolve_selected(&platform, platform_path.parent().unwrap(), selected)?;
    let scene: Scene = match draft {
        Some(scene) => scene,
        None => read(&scene_path)?,
    };
    load_resolved(
        platform_path,
        platform,
        scene_path,
        scene,
        robot_references,
        programs,
        None,
    )
}

/// Read only host settings; does not open project, library, or scene manifests.
pub fn load_platform(path: impl AsRef<Path>) -> Result<(PathBuf, Platform)> {
    let path = path
        .as_ref()
        .canonicalize()
        .context("resolve platform configuration")?;
    let platform: Platform = read(&path)?;
    version(platform.config_version, "platform")?;
    ensure!(
        platform.manager_bind.ip().is_loopback(),
        "manager_bind must use a loopback address until authentication is implemented"
    );
    if let Some(catalog) = &platform.catalog {
        name(&catalog.project, "database project")?;
        ensure!(
            platform.project.is_none()
                && platform.scene.as_os_str().is_empty()
                && platform.libraries.is_empty(),
            "database catalog cannot be combined with file directory manifests"
        );
    }
    Ok((path, platform))
}

/// Validate a scene resolved by a database directory, using host-only definition bindings.
pub fn load_bound_scene(
    path: impl AsRef<Path>,
    platform: Platform,
    scene: Scene,
    references: BTreeMap<String, PathBuf>,
    programs: &BTreeMap<String, Vec<Program>>,
    definitions: &BTreeMap<String, RobotDefinition>,
) -> Result<LoadedPlatform> {
    ensure!(
        platform.catalog.is_some(),
        "bound scene requires a database directory selector"
    );
    let path = path.as_ref().canonicalize()?;
    load_resolved(
        path.clone(),
        platform,
        path,
        scene,
        references,
        programs,
        Some(definitions),
    )
}

fn load_resolved(
    platform_path: PathBuf,
    mut platform: Platform,
    scene_path: PathBuf,
    mut scene: Scene,
    robot_references: BTreeMap<String, PathBuf>,
    programs: &BTreeMap<String, Vec<Program>>,
    definitions: Option<&BTreeMap<String, RobotDefinition>>,
) -> Result<LoadedPlatform> {
    if let Some(settings) = &mut platform.webots {
        settings.executable = relative_file(platform_path.parent().unwrap(), &settings.executable)?;
        settings.controller = relative_file(platform_path.parent().unwrap(), &settings.controller)?;
        ensure!(
            (100..=120_000).contains(&settings.startup_timeout_ms),
            "invalid physics startup timeout"
        );
        scene.world = Some(relative_file(
            scene_path.parent().unwrap(),
            scene
                .world
                .as_ref()
                .context("physics scene needs a world file")?,
        )?);
    } else {
        ensure!(
            scene.world.is_none(),
            "world needs platform.webots settings"
        );
    }
    version(scene.config_version, "scene")?;
    name(&scene.id, "scene")?;
    ensure!(
        scene.robots.len() <= 64,
        "a scene supports at most 64 robots"
    );
    let mut ids = BTreeSet::new();
    if let Some(value) = scene.ground_friction {
        ensure!(
            value.is_finite() && (0.0..=100.0).contains(&value),
            "ground friction must be between 0 and 100"
        );
    }
    if let Some(value) = scene.ground_rolling_resistance {
        ensure!(
            value.is_finite() && (0.0..=1.0).contains(&value),
            "rolling resistance must be between 0 and 1"
        );
    }
    validate_objects(&scene.objects, &mut ids)?;
    let mut robots = Vec::new();
    for instance in &scene.robots {
        name(&instance.id, "robot instance")?;
        ensure!(
            ids.insert(instance.id.clone()),
            "duplicate robot instance {}",
            instance.id
        );
        ensure!(
            instance.translation_m.iter().all(|v| v.is_finite()) && instance.yaw_rad.is_finite(),
            "robot {}: non-finite position",
            instance.id
        );
        transform::validate(instance.roll_rad, instance.pitch_rad, instance.scale, None)?;
        let definition_path = if platform.project.is_some() || platform.catalog.is_some() {
            ensure!(
                instance.definition.as_os_str().is_empty(),
                "project scene must use a pinned robot reference"
            );
            robot_references
                .get(
                    instance
                        .robot
                        .as_ref()
                        .context("scene robot needs a project reference")?,
                )
                .context("robot reference is not declared in project")?
                .clone()
        } else {
            ensure!(
                instance.robot.is_none(),
                "robot reference requires a project"
            );
            relative_file(scene_path.parent().unwrap(), &instance.definition)?
        };
        let mut definition: RobotDefinition = match definitions.and_then(|definitions| {
            instance
                .robot
                .as_ref()
                .and_then(|alias| definitions.get(alias))
        }) {
            Some(definition) => definition.clone(),
            None => read(&definition_path)?,
        };
        for mount in &mut definition.read_only_mounts {
            ensure!(
                !mount.source.as_os_str().is_empty(),
                "empty read-only mount source"
            );
            mount.source = definition_path
                .parent()
                .unwrap()
                .join(&mount.source)
                .canonicalize()
                .context("resolve read-only mount source relative to robot definition")?;
        }
        if let Some(programs) = programs.get(&definition_key(
            &definition.id,
            definition.version.as_deref(),
        )) {
            definition.programs = programs.clone();
        }
        if let Some(interfaces) = definition.interfaces.clone() {
            interfaces.apply(&mut definition)?;
        }
        definition
            .validate()
            .with_context(|| format!("robot instance {}", instance.id))?;
        let source_definition = definition.clone();
        project::select_programs(instance, &mut definition)?;
        ensure!(
            platform.webots.is_some() || definition.hardware.is_none(),
            "robot hardware needs platform.webots settings"
        );
        if platform.webots.is_some() {
            ensure!(
                definition.hardware.is_some(),
                "every physics robot needs a hardware definition"
            );
        }
        let prototype = relative_file(
            definition_path.parent().unwrap(),
            &definition.model.prototype,
        )?;
        robots.push(LoadedRobot {
            programs_pinned: false,
            source_definition,
            instance: instance.clone(),
            definition,
            prototype,
        });
    }
    for (instance, programs) in &platform.scheduling {
        let robot = robots
            .iter()
            .find(|r| &r.instance.id == instance)
            .with_context(|| format!("scheduling references unknown robot {instance}"))?;
        for (program, request) in programs {
            ensure!(
                robot.definition.programs.iter().any(|p| &p.id == program),
                "scheduling references unknown program {instance}/{program}"
            );
            ensure!(
                robot
                    .definition
                    .programs
                    .iter()
                    .find(|p| &p.id == program)
                    .is_some_and(|p| matches!(p.execution, Execution::Native)),
                "native realtime scheduling cannot be used with image programs"
            );
            ensure!(
                (1..=20).contains(&request.priority),
                "realtime priority must be 1..20"
            );
            ensure!(
                request.cpu_affinity.iter().all(|cpu| *cpu < 1024)
                    && request.cpu_affinity.iter().collect::<BTreeSet<_>>().len()
                        == request.cpu_affinity.len(),
                "CPU affinity requires unique Linux CPU indices below 1024"
            );
        }
    }
    Ok(LoadedPlatform {
        source_path: platform_path,
        platform,
        scene,
        robots,
    })
}

impl LoadedPlatform {
    pub fn status(&self) -> RuntimeStatus {
        RuntimeStatus {
            api_version: API_VERSION,
            capabilities: vec![
                "configuration_validation".into(),
                "configured_scene_status".into(),
            ],
            scene: SceneStatus {
                id: self.scene.id.clone(),
                phase: ScenePhase::Configured,
                robots: self
                    .robots
                    .iter()
                    .map(|robot| RobotStatus {
                        instance_id: robot.instance.id.clone(),
                        definition_id: robot.definition.id.clone(),
                        program_ids: robot
                            .definition
                            .programs
                            .iter()
                            .map(|p| p.id.clone())
                            .collect(),
                        programs_running: false,
                        devices_ready: false,
                        environment_running: false,
                        phase: arena_core::RobotPhase::Configured,
                        programs: robot
                            .definition
                            .programs
                            .iter()
                            .map(|p| arena_core::ProgramStatus {
                                id: p.id.clone(),
                                phase: arena_core::ProgramPhase::Stopped,
                                namespace_pid: None,
                                restart_count: 0,
                                last_exit_code: None,
                                error: None,
                                scheduling: None,
                            })
                            .collect(),
                        isolation: None,
                        failure: None,
                    })
                    .collect(),
                physics_running: false,
                competition_enabled: false,
            },
        }
    }
}

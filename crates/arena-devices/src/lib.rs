//! Device protocols and mechanical mappings. No Webots, HTTP, sockets or competition rules.
pub mod camera;
pub mod lidar;
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CanFrame {
    pub id: u32,
    pub len: u8,
    pub data: [u8; 8],
}
impl CanFrame {
    pub fn new(id: u32, payload: &[u8]) -> Result<Self> {
        ensure!(
            id <= 0x7ff && payload.len() <= 8,
            "only standard classic CAN data frames are supported"
        );
        let mut data = [0; 8];
        data[..payload.len()].copy_from_slice(payload);
        Ok(Self {
            id,
            len: payload.len() as u8,
            data,
        })
    }
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        ensure!(
            bytes.len() == 16,
            "classic CAN container must have 16 bytes"
        );
        let id = u32::from_le_bytes(bytes[..4].try_into()?);
        let len = bytes[4];
        ensure!(len <= 8, "CAN DLC exceeds 8");
        Self::new(id, &bytes[8..8 + len as usize])
    }
    pub fn encode(self) -> [u8; 16] {
        let mut bytes = [0; 16];
        bytes[..4].copy_from_slice(&self.id.to_le_bytes());
        bytes[4] = self.len;
        bytes[8..].copy_from_slice(&self.data);
        bytes
    }
}

pub mod link;
pub mod profiles;
mod protocols;
mod registry;
pub use registry::{CommandMode, DriverFactory, ModelDefinition, Registry};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotorSpec {
    pub name: String,
    pub model: String,
    pub bus: String,
    pub id: u8,
    pub joint: String,
    #[serde(default = "one")]
    pub ratio: f64,
    #[serde(default = "positive")]
    pub direction: i8,
    #[serde(default)]
    pub encoder_offset_rad: f64,
    #[serde(default)]
    pub calibration: Option<TorqueCalibration>,
    /// Instance-specific protocol options. Validated by the selected driver.
    #[serde(default)]
    pub protocol_config: serde_json::Value,
}
fn one() -> f64 {
    1.
}
fn positive() -> i8 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TorqueCalibration {
    pub torque_nm_at_limit: f64,
    pub source: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(from = "HardwareInput")]
pub struct HardwareConfig {
    pub schema_version: u32,
    pub joints: Vec<String>,
    pub motors: Vec<MotorSpec>,
    pub command_timeout_ms: u64,
    pub sample_timeout_ms: u64,
}
// Omitting the redundant actuator list opts into motor-order derivation.
// Explicit lists remain authoritative, including empty lists and unbound axes.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HardwareInput {
    schema_version: u32,
    joints: Option<Vec<String>>,
    motors: Vec<MotorSpec>,
    command_timeout_ms: u64,
    sample_timeout_ms: u64,
}
impl From<HardwareInput> for HardwareConfig {
    fn from(input: HardwareInput) -> Self {
        let joints = input.joints.unwrap_or_else(|| {
            let mut seen = BTreeSet::new();
            input
                .motors
                .iter()
                .filter(|m| seen.insert(&m.joint))
                .map(|m| m.joint.clone())
                .collect()
        });
        Self {
            schema_version: input.schema_version,
            joints,
            motors: input.motors,
            command_timeout_ms: input.command_timeout_ms,
            sample_timeout_ms: input.sample_timeout_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct JointSample {
    pub position_rad: f64,
    pub velocity_rad_s: f64,
    pub torque_nm: f64,
}
impl JointSample {
    fn valid(self) -> bool {
        [self.position_rad, self.velocity_rad_s, self.torque_nm]
            .iter()
            .all(|v| v.is_finite())
    }
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(tag = "mode", content = "value", rename_all = "snake_case")]
pub enum PhysicalCommand {
    Torque(f64),
    Velocity(f64),
}
impl Default for PhysicalCommand {
    fn default() -> Self {
        Self::Torque(0.)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CanAddress {
    pub command_id: u32,
    pub command_slot: u16,
    pub feedback_id: u32,
    /// None claims the whole feedback frame, Some distinguishes multiplexed devices.
    pub feedback_discriminator: Option<u16>,
}
#[derive(Debug, Clone, Copy, Default)]
pub struct CommandState {
    pub value: f64,
    pub enabled: bool,
}
#[derive(Debug, Clone, Copy)]
pub enum DecodedCommand {
    Mit {
        position: f64,
        velocity: f64,
        kp: f64,
        kd: f64,
        feed: f64,
        limit: f64,
    },
    Setpoint {
        value: f64,
        auto_enable: bool,
    },
    Enable,
    Disable,
}
/// Protocol extension point. No Webots handles, lifecycle or manufacturer's model enum.
/// Implementations must bound input and return finite values; expiry is owned by Devices.
pub trait MotorDriver: Send {
    fn address(&self) -> CanAddress;
    fn uses_mit(&self) -> bool {
        false
    }
    fn query_id(&self) -> Option<u32> {
        None
    }
    fn query(&self, _request: &CanFrame, _feedback: CanFrame) -> Result<Option<CanFrame>> {
        Ok(None)
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>>;
    fn feedback(&self, output_shaft: JointSample, command: CommandState) -> Result<CanFrame>;
}
struct Motor {
    spec: MotorSpec,
    model: ModelDefinition,
    driver: Box<dyn MotorDriver>,
    command: CommandState,
    mit: Option<DecodedCommand>,
    deadline_ns: u64,
}
impl Motor {
    fn sample_frame(&self, sample: JointSample) -> Result<CanFrame> {
        let spec = &self.spec;
        let scale = spec.ratio * spec.direction as f64;
        let output_shaft = JointSample {
            position_rad: sample.position_rad * scale + spec.encoder_offset_rad,
            velocity_rad_s: sample.velocity_rad_s * scale,
            torque_nm: sample.torque_nm / scale,
        };
        ensure!(output_shaft.valid(), "mechanical mapping overflow");
        self.driver.feedback(output_shaft, self.command)
    }
}
impl HardwareConfig {
    pub fn validate(&self) -> Result<()> {
        self.validate_with_registry(&Registry::builtins()?)
    }
    pub fn validate_with_registry(&self, registry: &Registry) -> Result<()> {
        self.instantiate(registry).map(|_| ())
    }
    fn instantiate(&self, registry: &Registry) -> Result<Vec<Motor>> {
        ensure!(
            self.schema_version == 1,
            "unsupported hardware schema version"
        );
        ensure!(
            self.command_timeout_ms > 0
                && self.command_timeout_ms <= 1000
                && self.sample_timeout_ms > 0
                && self.sample_timeout_ms <= 1000,
            "device timeouts must be 1..1000 ms"
        );
        let mut joints = BTreeSet::new();
        for joint in &self.joints {
            ensure!(
                !joint.is_empty() && joints.insert(joint),
                "empty or duplicate joint"
            );
        }
        let (mut names, mut slots) = (BTreeSet::new(), BTreeSet::new());
        let mut addresses: Vec<(&str, CanAddress)> = Vec::new();
        let mut joint_modes = BTreeMap::new();
        let mut joint_limits = BTreeMap::<&str, f64>::new();
        let mut motors = Vec::new();
        for spec in &self.motors {
            ensure!(
                !spec.name.is_empty() && names.insert(&spec.name),
                "empty or duplicate motor name"
            );
            ensure!(
                joints.contains(&spec.joint),
                "motor references unknown joint"
            );
            ensure!(
                spec.ratio.is_finite()
                    && spec.ratio > 0.
                    && [-1, 1].contains(&spec.direction)
                    && spec.encoder_offset_rad.is_finite(),
                "invalid mechanical mapping"
            );
            ensure!(
                !spec.bus.is_empty()
                    && spec.bus.len() < 16
                    && spec
                        .bus
                        .bytes()
                        .all(|v| v.is_ascii_alphanumeric() || v == b'_'),
                "invalid CAN interface"
            );
            let (model, driver) = registry.create(spec)?;
            let address = driver.address();
            ensure!(
                address.command_id <= 0x7ff && address.feedback_id <= 0x7ff,
                "invalid protocol CAN address"
            );
            ensure!(
                slots.insert((&spec.bus, address.command_id, address.command_slot)),
                "CAN command slot conflict"
            );
            for (bus, previous) in &addresses {
                ensure!(
                    *bus != spec.bus
                        || previous.feedback_id != address.feedback_id
                        || (previous.feedback_discriminator.is_some()
                            && address.feedback_discriminator.is_some()
                            && previous.feedback_discriminator != address.feedback_discriminator),
                    "CAN feedback address conflict"
                );
            }
            addresses.push((&spec.bus, address));
            if let Some(prior) = joint_modes.insert(&spec.joint, model.command_mode) {
                ensure!(
                    prior == CommandMode::Torque && model.command_mode == CommandMode::Torque,
                    "shared joint requires torque actuators"
                );
            }
            if let Some(calibration) = &spec.calibration {
                ensure!(
                    model.command_mode == CommandMode::Torque
                        && calibration.torque_nm_at_limit.is_finite()
                        && calibration.torque_nm_at_limit > 0.
                        && !calibration.source.trim().is_empty(),
                    "calibration requires finite torque and explicit source"
                );
            }
            let mapped_limit = match model.command_mode {
                CommandMode::Torque => {
                    spec.calibration
                        .as_ref()
                        .map(|v| v.torque_nm_at_limit)
                        .or(model.torque_nm_at_limit)
                        .expect("validated torque mapping")
                        * spec.ratio
                }
                CommandMode::Velocity => model.command_limit / spec.ratio,
            };
            let combined_limit = joint_limits.entry(&spec.joint).or_default();
            *combined_limit += mapped_limit;
            ensure!(
                combined_limit.is_finite(),
                "mechanical command mapping overflow"
            );
            motors.push(Motor {
                spec: spec.clone(),
                model,
                driver,
                command: CommandState::default(),
                mit: None,
                deadline_ns: 0,
            });
        }
        Ok(motors)
    }
}

pub struct Devices {
    config: HardwareConfig,
    motors: Vec<Motor>,
    samples: BTreeMap<String, JointSample>,
    sampled_ns: Option<u64>,
}
impl Devices {
    pub fn sampled_ns(&self) -> Option<u64> {
        self.sampled_ns
    }
    pub fn new(config: HardwareConfig) -> Result<Self> {
        Self::with_registry(config, &Registry::builtins()?)
    }
    pub fn with_registry(config: HardwareConfig, registry: &Registry) -> Result<Self> {
        let motors = config.instantiate(registry)?;
        Ok(Self {
            config,
            motors,
            samples: BTreeMap::new(),
            sampled_ns: None,
        })
    }
    /// Transport filters come from registered protocol addresses, never motor model names.
    pub fn can_command_ids(&self) -> BTreeMap<String, BTreeSet<u32>> {
        let mut buses = BTreeMap::<String, BTreeSet<u32>>::new();
        for motor in &self.motors {
            buses.entry(motor.spec.bus.clone()).or_default().extend(
                [
                    Some(motor.driver.address().command_id),
                    motor.driver.query_id(),
                ]
                .into_iter()
                .flatten(),
            );
        }
        buses
    }
    pub fn fresh(&self, now_ns: u64) -> bool {
        self.sampled_ns
            .is_some_and(|t| now_ns >= t && now_ns - t <= self.config.sample_timeout_ms * 1_000_000)
    }
    pub fn update(&mut self, samples: BTreeMap<String, JointSample>, now_ns: u64) -> Result<()> {
        ensure!(
            samples.len() == self.config.joints.len()
                && self
                    .config
                    .joints
                    .iter()
                    .all(|j| samples.get(j).is_some_and(|s| s.valid())),
            "incomplete or non-finite physical sample"
        );
        if let Some(previous) = self.sampled_ns {
            ensure!(now_ns > previous, "sample time must increase");
        }
        if !self.fresh(now_ns) {
            self.stop();
        }
        self.samples = samples;
        self.sampled_ns = Some(now_ns);
        Ok(())
    }
    pub fn stop(&mut self) {
        for motor in &mut self.motors {
            motor.command = CommandState::default();
            motor.deadline_ns = 0;
        }
    }
    /// A query must not arm a motor or refresh its command deadline.
    pub fn query(&mut self, bus: &str, request: &CanFrame, now: u64) -> Result<Option<CanFrame>> {
        if request.len > 8 || !self.fresh(now) {
            return Ok(None);
        }
        self.expire(now);
        for motor in &self.motors {
            if motor.spec.bus == bus && motor.driver.query_id() == Some(request.id) {
                let feedback = motor.sample_frame(self.samples[&motor.spec.joint])?;
                if let Some(reply) = motor.driver.query(request, feedback)? {
                    return Ok(Some(reply));
                }
            }
        }
        Ok(None)
    }
    pub fn receive(&mut self, bus: &str, frame: CanFrame, now_ns: u64) -> Result<bool> {
        ensure!(frame.id <= 0x7ff && frame.len <= 8, "invalid CAN frame");
        self.expire(now_ns);
        if !self.fresh(now_ns) {
            return Ok(false);
        }
        let mut accepted = false;
        for motor in &mut self.motors {
            if motor.spec.bus != bus || motor.driver.address().command_id != frame.id {
                continue;
            }
            let Some(command) = motor.driver.decode(&frame)? else {
                continue;
            };
            motor.mit = None;
            match command {
                DecodedCommand::Mit { .. } => {
                    if !motor.command.enabled {
                        continue;
                    }
                    motor.mit = Some(command);
                }
                DecodedCommand::Setpoint { value, auto_enable } => {
                    ensure!(value.is_finite(), "driver returned a non-finite command");
                    motor.command.enabled |= auto_enable;
                    motor.command.value = if motor.command.enabled {
                        value.clamp(-motor.model.command_limit, motor.model.command_limit)
                    } else {
                        0.
                    };
                }
                DecodedCommand::Enable => {
                    motor.command = CommandState {
                        enabled: true,
                        value: 0.,
                    }
                }
                DecodedCommand::Disable => motor.command = CommandState::default(),
            }
            motor.deadline_ns = now_ns.saturating_add(self.config.command_timeout_ms * 1_000_000);
            accepted = true;
        }
        Ok(accepted)
    }
    fn expire(&mut self, now: u64) {
        let fresh = self.fresh(now);
        for motor in &mut self.motors {
            if !fresh || now >= motor.deadline_ns {
                motor.mit = None;
                motor.command = CommandState::default();
            }
        }
    }
    pub fn commands(&mut self, now: u64) -> BTreeMap<String, PhysicalCommand> {
        self.expire(now);
        let mut result: BTreeMap<_, _> = self
            .config
            .joints
            .iter()
            .map(|j| (j.clone(), PhysicalCommand::Torque(0.)))
            .collect();
        for motor in &self.motors {
            if !motor.command.enabled {
                continue;
            }
            let spec = &motor.spec;
            let scale = spec.ratio * spec.direction as f64;
            if let Some(DecodedCommand::Mit {
                position,
                velocity,
                kp,
                kd,
                feed,
                limit,
            }) = motor.mit
            {
                let sample = self.samples[&spec.joint];
                let error = position - (sample.position_rad * scale + spec.encoder_offset_rad);
                let torque = kp * error + kd * (velocity - sample.velocity_rad_s * scale) + feed;
                result.insert(
                    spec.joint.clone(),
                    PhysicalCommand::Torque(torque.clamp(-limit, limit) * scale),
                );
                continue;
            }
            // An enable frame alone must not request a velocity hold.
            if motor.driver.uses_mit() {
                continue;
            }
            match motor.model.command_mode {
                CommandMode::Velocity => {
                    result.insert(
                        spec.joint.clone(),
                        PhysicalCommand::Velocity(motor.command.value / scale),
                    );
                }
                CommandMode::Torque => {
                    let torque_limit = spec
                        .calibration
                        .as_ref()
                        .map(|v| v.torque_nm_at_limit)
                        .or(motor.model.torque_nm_at_limit)
                        .expect("validated torque mapping");
                    if let Some(PhysicalCommand::Torque(value)) = result.get_mut(&spec.joint) {
                        *value += torque_limit
                            * (motor.command.value / motor.model.command_limit)
                            * scale;
                    }
                }
            }
        }
        result
    }
    pub fn feedback(&mut self, now: u64) -> Result<Vec<(String, CanFrame)>> {
        self.expire(now);
        if !self.fresh(now) {
            return Ok(Vec::new());
        }
        self.motors
            .iter()
            .map(|motor| {
                let spec = &motor.spec;
                let sample = self.samples[&spec.joint];
                Ok((spec.bus.clone(), motor.sample_frame(sample)?))
            })
            .collect()
    }
}
fn quantize(value: f64) -> i16 {
    value.round().clamp(i16::MIN as f64, i16::MAX as f64) as i16
}

pub fn imu_serial(rpy: [f64; 3], gyro: [f64; 3]) -> Result<Vec<u8>> {
    ensure!(
        rpy.iter().chain(&gyro).all(|v| v.is_finite()),
        "non-finite IMU sample"
    );
    let values = [
        rpy[2].to_degrees(),
        rpy[1].to_degrees(),
        rpy[0].to_degrees(),
        gyro[2],
        gyro[1],
        gyro[0],
    ];
    ensure!(
        values.iter().all(|v| (*v as f32).is_finite()),
        "IMU float32 overflow"
    );
    let mut bytes = vec![0x55, 0xaa, 1];
    for value in values {
        bytes.extend((value as f32).to_le_bytes());
    }
    Ok(bytes)
}

/// Bundled public model definitions used by devices and management clients.
pub fn builtin_models() -> Vec<ModelDefinition> {
    serde_json::from_str(include_str!("models.json")).expect("bundled device models are valid")
}

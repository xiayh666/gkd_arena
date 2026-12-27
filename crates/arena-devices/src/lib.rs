//! Device protocols and mechanical mappings. No Webots, HTTP, sockets or competition rules.
pub mod camera;
mod damiao;
mod drive;
pub use damiao::{DamiaoMode, DriveSettings, ServoSettings, damiao_drive};
pub use drive::shaft_peak_nm;
pub mod lidar;
use anyhow::{Result, ensure};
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
    /// Drive-side simulation settings, separate from the wire representation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drive: Option<DriveSettings>,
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
    pub communication_lost: bool,
}
#[derive(Debug, Clone, Copy)]
pub enum DecodedCommand {
    Mit {
        position: f64,
        velocity: f64,
        kp: f64,
        kd: f64,
        feed: f64,
    },
    Position {
        position: f64,
        speed_limit: f64,
        current_fraction: f64,
    },
    Setpoint {
        value: f64,
        auto_enable: bool,
    },
    Enable,
    Disable,
    ClearError,
    Zero,
}
/// Protocol codecs translate frames to and from SI units. They never
/// calculate an actuator effort or integrate an electrical/mechanical state.
pub trait MotorDriver: Send {
    fn address(&self) -> CanAddress;
    fn command_ids(&self) -> Vec<u32> {
        vec![self.address().command_id]
    }
    fn query_id(&self) -> Option<u32> {
        None
    }
    fn query(&self, _request: &CanFrame, _feedback: CanFrame) -> Result<Option<CanFrame>> {
        Ok(None)
    }
    fn request(
        &mut self,
        request: &CanFrame,
        feedback: CanFrame,
        _sample: JointSample,
        _enabled: bool,
    ) -> Result<Option<CanFrame>> {
        self.query(request, feedback)
    }
    fn on_power_cycle(&mut self) {}
    fn drive_mode(&self) -> Option<DamiaoMode> {
        None
    }
    fn timeout_ns(&self) -> Option<u64> {
        None
    }
    fn replies_to(&self, _id: u32) -> bool {
        false
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>>;
    fn feedback(&self, output_shaft: JointSample, command: CommandState) -> Result<CanFrame>;
}

struct Motor {
    spec: MotorSpec,
    model: ModelDefinition,
    driver: Box<dyn MotorDriver>,
    command: CommandState,
    target: Option<DecodedCommand>,
    servo: Option<drive::Servo>,
    last_command_ns: u64,
    // FE saves a local zero for this simulated board only. Never update the
    // assembly calibration, robot pose, or controller-side encoder offset.
    zero_rad: f64,
}
impl Motor {
    fn scale(&self) -> f64 {
        self.spec.ratio * f64::from(self.spec.direction)
    }
    fn shaft(&self, sample: JointSample) -> Result<JointSample> {
        let scale = self.scale();
        let shaft = JointSample {
            position_rad: sample.position_rad * scale + self.spec.encoder_offset_rad
                - self.zero_rad,
            velocity_rad_s: sample.velocity_rad_s * scale,
            torque_nm: sample.torque_nm / scale,
        };
        ensure!(shaft.valid(), "mechanical mapping overflow");
        Ok(shaft)
    }
    fn sample_frame(&self, sample: JointSample) -> Result<CanFrame> {
        self.driver.feedback(self.shaft(sample)?, self.command)
    }
    fn clear_target(&mut self) {
        self.target = None;
        self.command.value = 0.;
        if let Some(servo) = &mut self.servo {
            servo.reset(None);
        }
    }
    fn disable(&mut self) {
        self.clear_target();
        self.command.enabled = false;
    }
    fn accept(&mut self, decoded: DecodedCommand, sample: JointSample, now: u64) -> Result<bool> {
        match decoded {
            DecodedCommand::Disable => self.disable(),
            DecodedCommand::ClearError => self.command.communication_lost = false,
            DecodedCommand::Zero => {
                self.zero_rad += self.shaft(sample)?.position_rad;
                self.clear_target();
            }
            DecodedCommand::Enable => {
                if self.command.communication_lost {
                    return Ok(false);
                }
                // Repeated FC frames must neither reset the servo nor keep an
                // abandoned setpoint alive.
                if !self.command.enabled {
                    self.command.enabled = true;
                    self.last_command_ns = now;
                }
            }
            target => {
                if let DecodedCommand::Setpoint { value, auto_enable } = target {
                    ensure!(value.is_finite(), "driver returned a non-finite command");
                    self.command.enabled |= auto_enable;
                    if !self.command.enabled {
                        return Ok(false);
                    }
                    self.command.value =
                        value.clamp(-self.model.command_limit, self.model.command_limit);
                }
                if !self.command.enabled {
                    return Ok(false);
                }
                if self.target.is_none() {
                    if let Some(servo) = &mut self.servo {
                        servo.reset(Some(now));
                    }
                }
                self.target = Some(target);
                self.last_command_ns = now;
            }
        }
        Ok(true)
    }
    fn output(&mut self, sample: JointSample, sample_ns: u64) -> (PhysicalCommand, f64) {
        let Some(target) = self.target else {
            return (PhysicalCommand::default(), 0.);
        };
        let scale = self.scale();
        if self.servo.is_some() {
            let Ok(shaft) = self.shaft(sample) else {
                self.disable();
                return (PhysicalCommand::default(), 0.);
            };
            let drive = self
                .servo
                .as_mut()
                .unwrap()
                .evaluate(target, shaft, sample_ns);
            return (
                PhysicalCommand::Torque(drive.torque * scale),
                drive.damping * scale * scale,
            );
        }
        let cmd = match self.model.command_mode {
            CommandMode::Velocity => PhysicalCommand::Velocity(self.command.value / scale),
            CommandMode::Torque => {
                let peak = self
                    .spec
                    .calibration
                    .as_ref()
                    .map(|v| v.torque_nm_at_limit)
                    .or(self.model.torque_nm_at_limit)
                    .expect("validated torque mapping");
                PhysicalCommand::Torque(
                    peak * (self.command.value / self.model.command_limit) * scale,
                )
            }
        };
        (cmd, 0.)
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
            for id in driver.command_ids() {
                ensure!(
                    id <= 0x7ff && slots.insert((&spec.bus, id, address.command_slot)),
                    "CAN command slot conflict"
                );
            }
            if let Some(settings) = spec.drive {
                ensure!(
                    driver.drive_mode().is_some(),
                    "unsupported drive settings for motor {}",
                    spec.name
                );
                settings.validate()?;
            }
            let servo = driver
                .drive_mode()
                .map(|_| drive::Servo::new(&model, spec.drive.unwrap_or_default().servo));
            if servo.is_some() {
                ensure!(
                    (shaft_peak_nm(&model) * spec.ratio).is_finite()
                        && (spec.ratio * spec.ratio * 10000.).is_finite(),
                    "shaft mapping overflow"
                );
            }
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
                servo,
                target: None,
                last_command_ns: 0,
                zero_rad: 0.,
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
            let ids = buses.entry(motor.spec.bus.clone()).or_default();
            ids.extend(motor.driver.command_ids());
            ids.extend(motor.driver.query_id());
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
    /// Update the independent virtual board in a worker without allocating
    /// fresh keys, maps or a collection of frames on every physics step.
    pub fn update_single(&mut self, sample: JointSample, now: u64) -> Result<()> {
        ensure!(
            self.config.joints.len() == 1 && self.motors.len() == 1 && sample.valid(),
            "expected one motor and one finite sample"
        );
        if let Some(previous) = self.sampled_ns {
            ensure!(now > previous, "sample time must increase");
        }
        if !self.fresh(now) {
            self.stop();
        }
        if let Some(value) = self.samples.values_mut().next() {
            *value = sample;
        } else {
            self.samples.insert(self.config.joints[0].clone(), sample);
        }
        self.sampled_ns = Some(now);
        Ok(())
    }
    pub fn stop(&mut self) {
        for motor in &mut self.motors {
            motor.disable();
        }
    }
    pub fn power_cycle(&mut self) {
        self.stop();
        for motor in &mut self.motors {
            motor.command = CommandState::default();
            motor.driver.on_power_cycle();
        }
    }
    /// A configuration transaction cannot arm a motor or refresh its deadline.
    pub fn query(&mut self, bus: &str, request: &CanFrame, now: u64) -> Result<Option<CanFrame>> {
        if request.len > 8 || !self.fresh(now) {
            return Ok(None);
        }
        self.expire(now);
        for motor in &mut self.motors {
            if motor.spec.bus != bus || motor.driver.query_id() != Some(request.id) {
                continue;
            }
            let shaft = motor.shaft(self.samples[&motor.spec.joint])?;
            let feedback = motor.driver.feedback(shaft, motor.command)?;
            let before = motor.driver.drive_mode();
            if let Some(reply) =
                motor
                    .driver
                    .request(request, feedback, shaft, motor.command.enabled)?
            {
                if before != motor.driver.drive_mode() {
                    motor.clear_target();
                }
                // A shorter timeout takes effect against the last valid target.
                self.expire(now);
                return Ok(Some(reply));
            }
        }
        Ok(None)
    }
    pub fn receive(&mut self, bus: &str, frame: CanFrame, now: u64) -> Result<bool> {
        ensure!(frame.id <= 0x7ff && frame.len <= 8, "invalid CAN frame");
        self.expire(now);
        if !self.fresh(now) {
            return Ok(false);
        }
        let mut accepted = false;
        for motor in &mut self.motors {
            if motor.spec.bus != bus || motor.driver.address().command_id != frame.id {
                continue;
            }
            if let Some(command) = motor.driver.decode(&frame)? {
                accepted |= motor.accept(command, self.samples[&motor.spec.joint], now)?;
            }
        }
        Ok(accepted)
    }
    fn expire(&mut self, now: u64) {
        let fresh = self.fresh(now);
        let cap = self.config.command_timeout_ms * 1_000_000;
        for motor in &mut self.motors {
            if !motor.command.enabled {
                continue;
            }
            let age = now.saturating_sub(motor.last_command_ns);
            let timeout = motor.driver.timeout_ns().filter(|&t| t <= cap);
            let lost = fresh && timeout.is_some_and(|t| age >= t);
            if !fresh || age >= cap || lost {
                motor.disable();
                motor.command.communication_lost = lost;
            }
        }
    }
    pub fn commands(&mut self, now: u64) -> BTreeMap<String, PhysicalCommand> {
        self.expire(now);
        let mut result: BTreeMap<_, _> = self
            .config
            .joints
            .iter()
            .map(|j| (j.clone(), PhysicalCommand::default()))
            .collect();
        for motor in &mut self.motors {
            if motor.target.is_none() {
                continue;
            }
            let sample = self.samples[&motor.spec.joint];
            let (cmd, _) = motor.output(sample, self.sampled_ns.unwrap_or(now));
            let entry = result.get_mut(&motor.spec.joint).expect("validated joint");
            match (entry, cmd) {
                (PhysicalCommand::Torque(sum), PhysicalCommand::Torque(t)) => *sum += t,
                (entry, cmd) => *entry = cmd,
            }
        }
        result
    }
    /// Returns the fully evaluated joint command and its local damping.
    /// The latter is only the derivative needed by implicit physics solvers.
    pub fn command_single(&mut self, now: u64) -> Option<(PhysicalCommand, f64)> {
        self.expire(now);
        let [motor] = self.motors.as_mut_slice() else {
            return None;
        };
        let sample = *self.samples.get(&motor.spec.joint)?;
        Some(motor.output(sample, self.sampled_ns?))
    }
    pub fn feedback_single(&mut self, now: u64) -> Result<Option<CanFrame>> {
        self.expire(now);
        if !self.fresh(now) {
            return Ok(None);
        }
        let [motor] = self.motors.as_slice() else {
            return Ok(None);
        };
        motor
            .sample_frame(self.samples[&motor.spec.joint])
            .map(Some)
    }
    /// A matching poll may elicit status even when its full control ID is
    /// invalid for the active mode. Acceptance and feedback are independent.
    pub fn replies_to(&self, id: u32) -> bool {
        self.motors.iter().any(|m| m.driver.replies_to(id))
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

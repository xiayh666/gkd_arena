//! Built-in codecs. Model-specific limits and addresses are supplied as data.
use crate::{
    CanAddress, CanFrame, CommandMode, CommandState, DamiaoMode, DecodedCommand, JointSample,
    ModelDefinition, MotorDriver, MotorSpec, Registry, quantize,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use std::f64::consts::TAU;

pub(crate) fn register(registry: &mut Registry) -> Result<()> {
    registry.register_protocol("dji_grouped", dji)?;
    registry.register_protocol("float_velocity", velocity)?;
    registry.register_protocol("a0_current", a0)?;
    Ok(())
}
fn options<T: DeserializeOwned>(value: &Value) -> Result<T> {
    serde_json::from_value(if value.is_null() {
        serde_json::json!({})
    } else {
        value.clone()
    })
    .context("invalid protocol parameters")
}
fn require_mode(model: &ModelDefinition, expected: CommandMode) -> Result<()> {
    ensure!(
        model.command_mode == expected,
        "protocol does not support the model command mode"
    );
    Ok(())
}
fn no_instance_options(spec: &MotorSpec) -> Result<()> {
    ensure!(
        spec.protocol_config.is_null()
            || spec
                .protocol_config
                .as_object()
                .is_some_and(|o| o.is_empty()),
        "protocol does not accept instance options"
    );
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DjiParameters {
    command_ids: Vec<u32>,
    feedback_base: u32,
    max_id: u8,
    encoder_counts: u32,
    temperature: u8,
}
struct Dji {
    address: CanAddress,
    parameters: DjiParameters,
    reduction: f64,
}
fn dji(spec: &MotorSpec, model: &ModelDefinition) -> Result<Box<dyn MotorDriver>> {
    require_mode(model, CommandMode::Torque)?;
    no_instance_options(spec)?;
    let parameters: DjiParameters = options(&model.parameters)?;
    ensure!(
        spec.id > 0 && spec.id <= parameters.max_id,
        "motor ID outside model range"
    );
    ensure!(
        parameters.encoder_counts > 0
            && parameters.encoder_counts <= 65536
            && parameters.max_id > 0
            && parameters.command_ids.len() == (parameters.max_id as usize).div_ceil(4)
            && parameters.command_ids.iter().all(|id| *id <= 0x7ff)
            && parameters
                .feedback_base
                .checked_add(parameters.max_id as u32)
                .is_some_and(|id| id <= 0x7ff),
        "invalid grouped CAN address or encoder parameters"
    );
    let address = CanAddress {
        command_id: parameters.command_ids[(spec.id as usize - 1) / 4],
        command_slot: (spec.id as u16 - 1) % 4,
        feedback_id: parameters.feedback_base + spec.id as u32,
        feedback_discriminator: None,
    };
    Ok(Box::new(Dji {
        address,
        parameters,
        reduction: model.reduction,
    }))
}
impl MotorDriver for Dji {
    fn address(&self) -> CanAddress {
        self.address
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>> {
        if frame.id != self.address.command_id || frame.len != 8 {
            return Ok(None);
        }
        let slot = self.address.command_slot as usize * 2;
        Ok(Some(DecodedCommand::Setpoint {
            value: i16::from_be_bytes(frame.data[slot..slot + 2].try_into()?) as f64,
            auto_enable: true,
        }))
    }
    fn feedback(&self, sample: JointSample, command: CommandState) -> Result<CanFrame> {
        let mut bytes = [0; 8];
        let rotor_angle = sample.position_rad * self.reduction;
        let rpm = sample.velocity_rad_s * self.reduction * 60. / TAU;
        ensure!(
            rotor_angle.is_finite() && rpm.is_finite(),
            "rotor feedback overflow"
        );
        let encoder = (rotor_angle.rem_euclid(TAU) / TAU * self.parameters.encoder_counts as f64)
            .floor() as u32;
        // rem_euclid may round a tiny negative angle to TAU. The encoder
        // range is half-open even at that floating-point boundary.
        let encoder = (encoder % self.parameters.encoder_counts) as u16;
        bytes[..2].copy_from_slice(&encoder.to_be_bytes());
        bytes[2..4].copy_from_slice(&quantize(rpm).to_be_bytes());
        // Current is a command echo, not a measured current.
        bytes[4..6].copy_from_slice(&quantize(command.value).to_be_bytes());
        bytes[6] = self.parameters.temperature;
        CanFrame::new(self.address.feedback_id, &bytes)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VelocityParameters {
    /// Speed-mode CAN offset (Damiao: 0x200; legacy J6006: zero).
    #[serde(default)]
    command_base: u32,
    max_id: u8,
    position_range_rad: f64,
    velocity_range_rad_s: f64,
    torque_range_nm: f64,
    temperature: u8,
}
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct VelocityOptions {
    #[serde(default)]
    master_id: u32,
    dm_queries: Option<bool>,
    mit: Option<bool>,
    timeout_ticks: Option<u32>,
    position_range_rad: Option<f32>,
    velocity_range_rad_s: Option<f32>,
}
const MODES: [DamiaoMode; 4] = [
    DamiaoMode::Mit,
    DamiaoMode::PositionVelocity,
    DamiaoMode::Velocity,
    DamiaoMode::PositionForce,
];
fn control_id(mode: DamiaoMode, id: u8) -> u32 {
    (mode as u32 - 1) * 0x100 + u32::from(id)
}
#[derive(Clone, Copy)]
struct Registers {
    mode: DamiaoMode,
    timeout_ticks: Option<u32>,
}
struct Velocity {
    address: CanAddress,
    parameters: VelocityParameters,
    config: VelocityOptions,
    id: u8,
    registers: Registers,
    stored: Registers,
}
fn velocity(spec: &MotorSpec, model: &ModelDefinition) -> Result<Box<dyn MotorDriver>> {
    require_mode(model, CommandMode::Velocity)?;
    let mut parameters: VelocityParameters = options(&model.parameters)?;
    let config: VelocityOptions = options(&spec.protocol_config)?;
    if let Some(range) = config.velocity_range_rad_s {
        parameters.velocity_range_rad_s = f64::from(range);
    }
    if let Some(range) = config.position_range_rad {
        parameters.position_range_rad = f64::from(range);
    }
    ensure!(
        parameters.max_id <= 15 && spec.id > 0 && spec.id <= parameters.max_id,
        "motor ID outside velocity protocol range"
    );
    let dm = parameters.command_base == 0x200;
    ensure!(
        parameters
            .command_base
            .checked_add(parameters.max_id as u32)
            .is_some_and(|id| id <= 0x7ff)
            && config.master_id <= 0x7ff
            && (!dm || config.master_id != 0x7ff),
        "invalid velocity protocol CAN address"
    );
    ensure!(
        [
            parameters.position_range_rad,
            parameters.velocity_range_rad_s,
            parameters.torque_range_nm
        ]
        .iter()
        .all(|&v| (v as f32).is_finite() && (v as f32) > 0.),
        "invalid feedback ranges"
    );
    ensure!(
        dm || (config.dm_queries != Some(true) && config.mit != Some(true)),
        "Damiao settings require a compatible protocol"
    );
    let mode = spec
        .drive
        .map(|s| s.control_mode)
        .unwrap_or(if config.mit == Some(true) {
            DamiaoMode::Mit
        } else {
            DamiaoMode::Velocity
        });
    let address = CanAddress {
        command_id: parameters.command_base + spec.id as u32,
        command_slot: 0,
        feedback_id: config.master_id,
        feedback_discriminator: Some(spec.id as u16),
    };
    let registers = Registers {
        mode,
        timeout_ticks: config.timeout_ticks,
    };
    Ok(Box::new(Velocity {
        config,
        address,
        parameters,
        id: spec.id,
        registers,
        stored: registers,
    }))
}
impl Velocity {
    fn is_dm(&self) -> bool {
        self.parameters.command_base == 0x200
    }
    // Only emulate documented registers with an unambiguous value. Simulation
    // PI gains in shaft SI units are NOT factory ASR/APR register readings.
    fn read_register(&self, rid: u8, shaft: JointSample) -> Option<u32> {
        Some(match rid {
            7 => self.address.feedback_id,
            8 => u32::from(self.id),
            9 => self.registers.timeout_ticks?,
            10 => self.registers.mode as u32,
            21 => (self.parameters.position_range_rad as f32).to_bits(),
            22 => (self.parameters.velocity_range_rad_s as f32).to_bits(),
            23 => (self.parameters.torque_range_nm as f32).to_bits(),
            0x50 | 0x51 if (shaft.position_rad as f32).is_finite() => {
                (shaft.position_rad as f32).to_bits()
            }
            _ => return None,
        })
    }
}
impl MotorDriver for Velocity {
    fn drive_mode(&self) -> Option<DamiaoMode> {
        self.is_dm().then_some(self.registers.mode)
    }
    fn timeout_ns(&self) -> Option<u64> {
        if !self.is_dm() {
            return None;
        }
        self.registers
            .timeout_ticks
            .filter(|&t| t > 0)
            .map(|t| u64::from(t) * 50_000)
    }
    fn on_power_cycle(&mut self) {
        self.registers = self.stored;
    }
    fn query_id(&self) -> Option<u32> {
        self.config
            .dm_queries
            .unwrap_or_else(|| self.is_dm())
            .then_some(0x7ff)
    }
    fn replies_to(&self, id: u32) -> bool {
        self.is_dm() && id & 255 == u32::from(self.id)
    }
    fn request(
        &mut self,
        request: &CanFrame,
        feedback: CanFrame,
        shaft: JointSample,
        enabled: bool,
    ) -> Result<Option<CanFrame>> {
        let mut b = request.data;
        if b[..2] != [self.id, 0] {
            return Ok(None);
        }
        let len = match (request.len, b[2], b[3]) {
            (4, 0xcc, 0) => return Ok(Some(feedback)),
            (4 | 8, 0x33, rid) if request.len == 4 || b[4..] == [0; 4] => {
                let Some(value) = self.read_register(rid, shaft) else {
                    return Ok(None);
                };
                b[4..].copy_from_slice(&value.to_le_bytes());
                8
            }
            (8, 0x55, rid) => {
                let value = u32::from_le_bytes(b[4..].try_into()?);
                match rid {
                    9 => self.registers.timeout_ticks = Some(value),
                    10 if (1..=4).contains(&value) => {
                        self.registers.mode = MODES[(value - 1) as usize]
                    }
                    _ => return Ok(None),
                }
                8
            }
            (4, 0xaa, 1) if !enabled => {
                self.stored = self.registers;
                4
            }
            _ => return Ok(None),
        };
        Ok(Some(CanFrame::new(self.address.feedback_id, &b[..len])?))
    }
    fn address(&self) -> CanAddress {
        let mut address = self.address;
        if self.is_dm() {
            address.command_id = control_id(self.registers.mode, self.id);
        }
        address
    }
    fn command_ids(&self) -> Vec<u32> {
        if self.is_dm() {
            MODES.map(|m| control_id(m, self.id)).to_vec()
        } else {
            vec![self.address.command_id]
        }
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>> {
        if frame.id != self.address().command_id {
            return Ok(None);
        }
        let b = frame.data;
        if frame.len == 8 && b[..7] == [255; 7] {
            match b[7] {
                0xfc => return Ok(Some(DecodedCommand::Enable)),
                0xfd => return Ok(Some(DecodedCommand::Disable)),
                0xfb if self.is_dm() => return Ok(Some(DecodedCommand::ClearError)),
                0xfe if self.is_dm() => return Ok(Some(DecodedCommand::Zero)),
                _ => {}
            }
        }
        let read = |offset: usize| {
            f64::from(f32::from_le_bytes(
                b[offset..offset + 4].try_into().unwrap(),
            ))
        };
        let command = match (self.registers.mode, frame.len) {
            (DamiaoMode::Mit, 8) => {
                let word = u64::from_be_bytes(b);
                let field = |shift: u32| ((word >> shift) & 4095) as f64 / 4095.;
                DecodedCommand::Mit {
                    position: ((word >> 48) as f64 * 2. / 65535. - 1.)
                        * self.parameters.position_range_rad,
                    velocity: (2. * field(36) - 1.) * self.parameters.velocity_range_rad_s,
                    kp: 500. * field(24),
                    kd: 5. * field(12),
                    feed: (2. * field(0) - 1.) * self.parameters.torque_range_nm,
                }
            }
            (DamiaoMode::Velocity, 4) => {
                let value = read(0);
                if self.is_dm() && !value.is_finite() {
                    return Ok(None);
                }
                ensure!(value.is_finite(), "non-finite velocity");
                DecodedCommand::Setpoint {
                    value,
                    auto_enable: false,
                }
            }
            (DamiaoMode::PositionVelocity, 8) if read(0).is_finite() && read(4).is_finite() => {
                DecodedCommand::Position {
                    position: read(0),
                    speed_limit: read(4).abs(),
                    current_fraction: 1.,
                }
            }
            (DamiaoMode::PositionForce, 8) if read(0).is_finite() => {
                let bounded = |lo, hi| f64::from(u16::from_le_bytes([lo, hi]).min(10000));
                DecodedCommand::Position {
                    position: read(0),
                    speed_limit: bounded(b[4], b[5]) / 100.,
                    current_fraction: bounded(b[6], b[7]) / 10000.,
                }
            }
            _ => return Ok(None),
        };
        Ok(Some(command))
    }
    fn feedback(&self, sample: JointSample, command: CommandState) -> Result<CanFrame> {
        fn pack(value: f64, range: f64, maximum: f64) -> u16 {
            ((value / range + 1.) * maximum / 2.)
                .round()
                .clamp(0., maximum) as u16
        }
        let p = pack(
            sample.position_rad,
            self.parameters.position_range_rad,
            65535.,
        );
        let v = pack(
            sample.velocity_rad_s,
            self.parameters.velocity_range_rad_s,
            4095.,
        );
        let t = pack(sample.torque_nm, self.parameters.torque_range_nm, 4095.);
        CanFrame::new(
            self.address.feedback_id,
            &[
                (if command.communication_lost {
                    0xd0
                } else if command.enabled {
                    0x10
                } else {
                    0
                }) | self.id,
                (p >> 8) as u8,
                p as u8,
                (v >> 4) as u8,
                ((v & 15) << 4 | (t >> 8)) as u8,
                t as u8,
                self.parameters.temperature,
                self.parameters.temperature,
            ],
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct A0Parameters {
    address_base: u32,
    max_id: u8,
    temperature: u8,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct A0Options {
    speed_rad_per_count: f64,
    #[serde(default = "encoder_counts")]
    encoder_counts_per_turn: u32,
}
fn encoder_counts() -> u32 {
    65535
}
struct A0 {
    address: CanAddress,
    parameters: A0Parameters,
    config: A0Options,
}
fn a0(spec: &MotorSpec, model: &ModelDefinition) -> Result<Box<dyn MotorDriver>> {
    require_mode(model, CommandMode::Torque)?;
    let parameters: A0Parameters = options(&model.parameters)?;
    let config: A0Options = options(&spec.protocol_config)?;
    ensure!(
        spec.id > 0 && spec.id <= parameters.max_id,
        "motor ID outside A0 range"
    );
    ensure!(
        config.speed_rad_per_count.is_finite()
            && config.speed_rad_per_count > 0.
            && (1..=65536).contains(&config.encoder_counts_per_turn),
        "A0 needs speed scaling and encoder range"
    );
    let id = parameters
        .address_base
        .checked_add(spec.id as u32)
        .context("A0 address overflow")?;
    let address = CanAddress {
        command_id: id,
        command_slot: 0,
        feedback_id: id,
        feedback_discriminator: None,
    };
    Ok(Box::new(A0 {
        address,
        parameters,
        config,
    }))
}
impl MotorDriver for A0 {
    fn address(&self) -> CanAddress {
        self.address
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>> {
        if frame.id != self.address.command_id || frame.len != 8 || frame.data[0] != 0xa0 {
            return Ok(None);
        }
        Ok(Some(DecodedCommand::Setpoint {
            value: i16::from_le_bytes(frame.data[4..6].try_into()?) as f64,
            auto_enable: true,
        }))
    }
    fn feedback(&self, sample: JointSample, command: CommandState) -> Result<CanFrame> {
        let mut bytes = [0xa0, self.parameters.temperature, 0, 0, 0, 0, 0, 0];
        bytes[2..4].copy_from_slice(&quantize(command.value).to_le_bytes());
        let speed = sample.velocity_rad_s / self.config.speed_rad_per_count;
        ensure!(speed.is_finite(), "A0 feedback speed overflow");
        bytes[4..6].copy_from_slice(&quantize(speed).to_le_bytes());
        let encoder = (sample.position_rad.rem_euclid(TAU) / TAU
            * self.config.encoder_counts_per_turn as f64)
            .round()
            .clamp(0., 65535.) as u16;
        bytes[6..].copy_from_slice(&encoder.to_le_bytes());
        CanFrame::new(self.address.feedback_id, &bytes)
    }
}

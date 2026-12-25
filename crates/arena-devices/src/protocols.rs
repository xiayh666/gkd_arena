//! Built-in codecs. Model-specific limits and addresses are supplied as data.
use crate::{
    quantize, CanAddress, CanFrame, CommandMode, CommandState, DecodedCommand, JointSample,
    ModelDefinition, MotorDriver, MotorSpec, Registry,
};
use anyhow::{ensure, Context, Result};
use serde::{de::DeserializeOwned, Deserialize};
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
    #[serde(default)]
    dm_queries: bool,
    #[serde(default)]
    mit: bool,
    timeout_ticks: Option<u32>,
    position_range_rad: Option<f32>,
    velocity_range_rad_s: Option<f32>,
}
struct Velocity {
    address: CanAddress,
    parameters: VelocityParameters,
    config: VelocityOptions,
    id: u8,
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
    ensure!(
        parameters
            .command_base
            .checked_add(parameters.max_id as u32)
            .is_some_and(|id| id <= 0x7ff)
            && config.master_id <= 0x7ff,
        "invalid velocity protocol CAN address"
    );
    ensure!(
        [
            parameters.position_range_rad,
            parameters.velocity_range_rad_s,
            parameters.torque_range_nm
        ]
        .iter()
        .all(|v| v.is_finite() && *v > 0.),
        "invalid feedback ranges"
    );
    let address = CanAddress {
        command_id: (if config.mit {
            0
        } else {
            parameters.command_base
        }) + spec.id as u32,
        command_slot: 0,
        feedback_id: config.master_id,
        feedback_discriminator: Some(spec.id as u16),
    };
    ensure!(
        !config.dm_queries || parameters.command_base == 0x200,
        "DM queries need a 0x200 velocity base"
    );
    Ok(Box::new(Velocity {
        config,
        address,
        parameters,
        id: spec.id,
    }))
}
impl MotorDriver for Velocity {
    fn uses_mit(&self) -> bool {
        self.config.mit
    }
    fn query_id(&self) -> Option<u32> {
        self.config.dm_queries.then_some(0x7ff)
    }
    fn query(&self, request: &CanFrame, feedback: CanFrame) -> Result<Option<CanFrame>> {
        let b = request.data;
        if b[..2] != [self.id, 0] {
            return Ok(None);
        }
        if request.len == 4 && b[2..4] == [0xcc, 0] {
            return Ok(Some(feedback));
        }
        if request.len != 8 || b[2] != 0x33 || b[4..] != [0; 4] {
            return Ok(None);
        }
        let value = match b[3] {
            7 => self.address.feedback_id,
            8 => u32::from(self.id),
            9 => match self.config.timeout_ticks {
                Some(t) => t,
                None => return Ok(None),
            },
            10 => {
                if self.config.mit {
                    1
                } else {
                    3
                }
            }
            21 => (self.parameters.position_range_rad as f32).to_bits(),
            22 => (self.parameters.velocity_range_rad_s as f32).to_bits(),
            23 => (self.parameters.torque_range_nm as f32).to_bits(),
            _ => return Ok(None),
        };
        let mut reply = b;
        reply[4..].copy_from_slice(&value.to_le_bytes());
        Ok(Some(CanFrame::new(self.address.feedback_id, &reply)?))
    }
    fn address(&self) -> CanAddress {
        self.address
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>> {
        if frame.id != self.address.command_id {
            return Ok(None);
        }
        let payload = &frame.data[..frame.len as usize];
        if payload == [255, 255, 255, 255, 255, 255, 255, 252] {
            return Ok(Some(DecodedCommand::Enable));
        }
        if payload == [255, 255, 255, 255, 255, 255, 255, 253] {
            return Ok(Some(DecodedCommand::Disable));
        }
        if self.config.mit {
            if payload.len() != 8 || payload[..7] == [255; 7] {
                return Ok(None);
            }
            let word = u64::from_be_bytes(frame.data);
            let field = |shift: u32| ((word >> shift) & 4095) as f64 / 4095.;
            let limit = self.parameters.torque_range_nm;
            return Ok(Some(DecodedCommand::Mit {
                position: ((word >> 48) as f64 * 2. / 65535. - 1.)
                    * self.parameters.position_range_rad,
                velocity: (2. * field(36) - 1.) * self.parameters.velocity_range_rad_s,
                kp: 500. * field(24),
                kd: 5. * field(12),
                feed: (2. * field(0) - 1.) * limit,
                limit,
            }));
        }
        if payload.len() != 4 {
            return Ok(None);
        }
        let value = f32::from_le_bytes(payload.try_into()?) as f64;
        ensure!(value.is_finite(), "non-finite velocity");
        Ok(Some(DecodedCommand::Setpoint {
            value,
            auto_enable: false,
        }))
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
                (if command.enabled { 0x10 } else { 0 }) | self.id,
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

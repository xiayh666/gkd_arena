//! Local device wire format. Encoding only; this module opens no sockets or SDK handles.
use crate::{HardwareConfig, ModelDefinition};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const HEADER: usize = 28;
pub const MAX_PACKET: usize = 4096;
pub const CAN_COMMAND: u8 = 1;
pub const CAN_FEEDBACK: u8 = 2;
pub const SERIAL_FEEDBACK: u8 = 3;
/// One-shot reply, never replay through cyclic CAN scheduling.
pub const CAN_REPLY: u8 = 6;
pub const HEARTBEAT: u8 = 4;

pub fn encode(
    kind: u8,
    endpoint: u16,
    generation: [u8; 16],
    sampled_ns: u64,
    payload: &[u8],
) -> Result<Vec<u8>> {
    ensure!(
        payload.len() <= MAX_PACKET - HEADER,
        "device packet too large"
    );
    let mut bytes = vec![1, kind];
    bytes.extend(endpoint.to_le_bytes());
    bytes.extend(generation);
    bytes.extend(sampled_ns.to_le_bytes());
    bytes.extend(payload);
    Ok(bytes)
}
pub struct Packet<'a> {
    pub kind: u8,
    pub endpoint: u16,
    pub sampled_ns: u64,
    pub payload: &'a [u8],
}
pub fn decode<'a>(
    bytes: &'a [u8],
    generation: &[u8; 16],
    now_ns: u64,
    timeout_ns: u64,
) -> Result<Packet<'a>> {
    ensure!(
        (HEADER..=MAX_PACKET).contains(&bytes.len()) && bytes[0] == 1,
        "invalid device envelope"
    );
    ensure!(&bytes[4..20] == generation, "wrong device generation");
    let sampled_ns = u64::from_le_bytes(bytes[20..28].try_into()?);
    ensure!(
        sampled_ns <= now_ns && now_ns - sampled_ns <= timeout_ns,
        "expired device source"
    );
    Ok(Packet {
        kind: bytes[1],
        endpoint: u16::from_le_bytes(bytes[2..4].try_into()?),
        sampled_ns,
        payload: &bytes[HEADER..],
    })
}
pub fn now_ns() -> u64 {
    // Instant's reference is process-local; CLOCK_MONOTONIC is shared by these host processes.
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    assert_eq!(
        unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut time) },
        0
    );
    time.tv_sec as u64 * 1_000_000_000 + time.tv_nsec as u64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImuSpec {
    pub name: String,
    pub orientation_device: String,
    pub gyro_device: String,
    pub serial_port: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteSpec {
    pub name: String,
    pub serial_port: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ElectromagnetSpec {
    pub name: String,
    pub bus: String,
    pub command_id: u32,
    pub bit: u8,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HardwareDefinition {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub electromagnets: Vec<ElectromagnetSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lidars: Vec<crate::lidar::LidarSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cameras: Vec<crate::camera::CameraSpec>,
    pub devices: HardwareConfig,
    #[serde(default)]
    pub models: Vec<ModelDefinition>,
    #[serde(default)]
    pub imus: Vec<ImuSpec>,
    #[serde(default)]
    pub remotes: Vec<RemoteSpec>,
}
impl HardwareDefinition {
    pub fn registry(&self) -> Result<crate::Registry> {
        let mut channels = std::collections::BTreeSet::new();
        let mut names = std::collections::BTreeSet::new();
        for m in &self.electromagnets {
            ensure!(
                !m.name.is_empty()
                    && !m.bus.is_empty()
                    && m.command_id <= 0x7ff
                    && m.bit < 8
                    && names.insert(&m.name)
                    && channels.insert((&m.bus, m.command_id, m.bit)),
                "invalid or duplicate electromagnet channel"
            );
        }
        let mut registry = crate::Registry::builtins()?;
        for model in &self.models {
            registry.register_model(model.clone())?;
        }
        Ok(registry)
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ControllerConfig {
    pub robot_id: String,
    pub generation: [u8; 16],
    pub definition: HardwareDefinition,
    pub buses: Vec<String>,
    #[serde(default)]
    pub can_command_ids: std::collections::BTreeMap<String, std::collections::BTreeSet<u32>>,
    pub serial_ports: Vec<String>,
    pub socket: PathBuf,
    pub peer: PathBuf,
    pub diagnostic: PathBuf,
    pub enabled_file: PathBuf,
    pub fault_file: PathBuf,
    pub max_joint_torque_nm: f64,
    #[serde(default)]
    pub diagnostic_position_device: Option<String>,
}

/// Existing RoboCtrl ControlPad wire format; no automatic unlock or source substitution.
pub fn control_pad(values: &[i32; 13]) -> Result<Vec<u8>> {
    ensure!(
        values[..5].iter().all(|v| (-660..=660).contains(v)),
        "remote channels outside -660..660"
    );
    ensure!(
        (1..=3).contains(&values[5]) && (1..=3).contains(&values[6]),
        "invalid remote switch"
    );
    ensure!(
        values[7..10].iter().all(|v| (-32768..=32767).contains(v)),
        "invalid mouse channel"
    );
    ensure!(
        (0..=1).contains(&values[10])
            && (0..=1).contains(&values[11])
            && (0..=65535).contains(&values[12]),
        "invalid remote buttons"
    );
    let mut bytes = vec![0x55, 0xaa, 2];
    for value in values {
        bytes.extend(value.to_le_bytes());
    }
    Ok(bytes)
}

/// One complete physical sample crosses the datagram queue atomically. Separate per-device
/// sends can fill the queue with CAN frames while continually dropping the trailing IMU.
pub const FEEDBACK_SAMPLE: u8 = 5;
pub struct FeedbackEntry<'a> {
    pub kind: u8,
    pub endpoint: u16,
    pub payload: &'a [u8],
}
pub fn encode_feedback(
    can: &[(u16, crate::CanFrame)],
    serial: &[(u16, Vec<u8>)],
) -> Result<Vec<u8>> {
    ensure!(
        can.len() + serial.len() <= u16::MAX as usize,
        "too many physical sample entries"
    );
    let mut payload = ((can.len() + serial.len()) as u16).to_le_bytes().to_vec();
    let mut append = |kind: u8, endpoint: u16, bytes: &[u8]| -> Result<()> {
        ensure!(
            payload.len() + 5 + bytes.len() <= MAX_PACKET - HEADER,
            "physical sample exceeds device datagram limit"
        );
        payload.push(kind);
        payload.extend(endpoint.to_le_bytes());
        payload.extend((bytes.len() as u16).to_le_bytes());
        payload.extend(bytes);
        Ok(())
    };
    for (endpoint, frame) in can {
        append(CAN_FEEDBACK, *endpoint, &frame.encode())?;
    }
    for (endpoint, bytes) in serial {
        ensure!(!bytes.is_empty(), "empty serial feedback");
        append(SERIAL_FEEDBACK, *endpoint, bytes)?;
    }
    Ok(payload)
}
pub fn decode_feedback(mut payload: &[u8]) -> Result<Vec<FeedbackEntry<'_>>> {
    ensure!(
        payload.len() <= MAX_PACKET - HEADER,
        "physical sample too large"
    );
    ensure!(payload.len() >= 2, "missing physical sample entry count");
    let count = u16::from_le_bytes(payload[..2].try_into()?) as usize;
    payload = &payload[2..];
    let mut entries = Vec::new();
    for _ in 0..count {
        ensure!(payload.len() >= 5, "truncated physical sample entry");
        let kind = payload[0];
        let endpoint = u16::from_le_bytes(payload[1..3].try_into()?);
        let size = u16::from_le_bytes(payload[3..5].try_into()?) as usize;
        ensure!(
            size > 0 && payload.len() >= 5 + size,
            "truncated physical sample payload"
        );
        let bytes = &payload[5..5 + size];
        match kind {
            CAN_FEEDBACK => {
                crate::CanFrame::decode(bytes)?;
            }
            SERIAL_FEEDBACK => {}
            _ => anyhow::bail!("invalid physical sample entry kind"),
        }
        entries.push(FeedbackEntry {
            kind,
            endpoint,
            payload: bytes,
        });
        payload = &payload[5 + size..];
    }
    ensure!(
        payload.is_empty(),
        "unexpected physical sample trailing bytes"
    );
    Ok(entries)
}

//! Portable robot-local endpoints. These declarations never select host devices.
use crate::RobotDefinition;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InterfaceConfiguration {
    #[serde(default)]
    pub can: Vec<CanInterface>,
    #[serde(default)]
    pub serial: Vec<SerialInterface>,
    #[serde(default)]
    pub network: Vec<NetworkEndpoint>,
    #[serde(default)]
    pub components: BTreeMap<String, Connection>,
    #[serde(default)]
    pub programs: BTreeMap<String, Vec<String>>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CanInterface {
    pub name: String,
    pub bitrate: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SerialInterface {
    pub name: String,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub stop_bits: u8,
    pub parity: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NetworkEndpoint {
    pub name: String,
    pub protocol: String,
    pub address: String,
    pub port: u16,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Connection {
    pub interface: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<u8>,
}
impl InterfaceConfiguration {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.can.len() + self.serial.len() + self.network.len() <= 128,
            "too many interfaces"
        );
        let mut names = BTreeSet::new();
        for name in self
            .can
            .iter()
            .map(|i| &i.name)
            .chain(self.serial.iter().map(|i| &i.name))
            .chain(self.network.iter().map(|i| &i.name))
        {
            ensure!(
                !name.is_empty()
                    && name.len() <= 32
                    && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
                "invalid interface name"
            );
            ensure!(names.insert(name), "duplicate interface {name}");
        }
        for i in &self.can {
            ensure!(
                i.name.len() < 16 && i.name != "lo",
                "invalid CAN interface name"
            );
            ensure!(
                (1000..=10_000_000).contains(&i.bitrate),
                "invalid CAN bitrate"
            );
        }
        for i in &self.serial {
            ensure!(
                (300..=4_000_000).contains(&i.baud_rate)
                    && (5..=8).contains(&i.data_bits)
                    && [1, 2].contains(&i.stop_bits)
                    && ["none", "even", "odd"].contains(&i.parity.as_str()),
                "invalid serial parameters"
            );
        }
        let mut sockets = BTreeSet::new();
        for i in &self.network {
            ensure!(
                ["tcp", "udp"].contains(&i.protocol.as_str())
                    && ["127.0.0.1", "::1"].contains(&i.address.as_str())
                    && i.port > 0,
                "invalid isolated network endpoint"
            );
            ensure!(
                sockets.insert((&i.protocol, &i.address, i.port)),
                "network endpoint address conflict"
            );
        }
        ensure!(
            self.components.len() <= 256 && self.programs.len() <= 64,
            "too many interface bindings"
        );
        for c in self.components.values() {
            ensure!(
                names.contains(&c.interface),
                "component refers to an unknown interface"
            );
        }
        for refs in self.programs.values() {
            ensure!(
                refs.len() <= 128
                    && refs.iter().collect::<BTreeSet<_>>().len() == refs.len()
                    && refs.iter().all(|i| names.contains(i)),
                "invalid program interface binding"
            );
        }
        Ok(())
    }
    pub fn from_robot(robot: &RobotDefinition) -> Self {
        robot.interfaces.clone().unwrap_or_else(|| Self {
            can: robot
                .can_buses
                .iter()
                .map(|name| CanInterface {
                    name: name.clone(),
                    bitrate: 1_000_000,
                })
                .collect(),
            serial: robot
                .serial_ports
                .iter()
                .map(|name| SerialInterface {
                    name: name.clone(),
                    baud_rate: 115200,
                    data_bits: 8,
                    stop_bits: 1,
                    parity: "none".into(),
                })
                .collect(),
            ..Self::default()
        })
    }
    pub fn apply(&self, robot: &mut RobotDefinition) -> Result<()> {
        self.validate()?;
        robot.can_buses = self.can.iter().map(|i| i.name.clone()).collect();
        robot.serial_ports = self.serial.iter().map(|i| i.name.clone()).collect();
        for (key, c) in &self.components {
            let (kind, name) = key
                .split_once(':')
                .ok_or_else(|| anyhow::anyhow!("invalid component binding key"))?;
            if kind == "motor" {
                ensure!(
                    self.can.iter().any(|i| i.name == c.interface),
                    "motor requires CAN interface"
                );
                let m = robot
                    .hardware
                    .as_mut()
                    .and_then(|h| h.devices.motors.iter_mut().find(|m| m.name == name))
                    .ok_or_else(|| anyhow::anyhow!("unknown motor binding"))?;
                m.bus = c.interface.clone();
                if let Some(address) = c.address {
                    ensure!(address > 0, "invalid motor address");
                    m.id = address;
                }
            } else if kind == "imu" || kind == "remote" {
                ensure!(
                    c.address.is_none() && self.serial.iter().any(|i| i.name == c.interface),
                    "receiver requires serial interface"
                );
                let h = robot
                    .hardware
                    .as_mut()
                    .ok_or_else(|| anyhow::anyhow!("robot has no receiver hardware"))?;
                if kind == "imu" {
                    h.imus
                        .iter_mut()
                        .find(|i| i.name == name)
                        .ok_or_else(|| anyhow::anyhow!("unknown IMU binding"))?
                        .serial_port = c.interface.clone();
                } else {
                    h.remotes
                        .iter_mut()
                        .find(|i| i.name == name)
                        .ok_or_else(|| anyhow::anyhow!("unknown remote binding"))?
                        .serial_port = c.interface.clone();
                }
            } else {
                ensure!(
                    ["component", "camera", "video"].contains(&kind)
                        && !name.is_empty()
                        && c.address.is_none(),
                    "invalid component binding"
                );
                ensure!(
                    self.network.iter().any(|i| i.name == c.interface),
                    "camera/custom component requires network endpoint"
                );
            }
        }
        robot.interfaces = Some(self.clone());
        self.apply_programs(robot)
    }
    pub fn apply_programs(&self, robot: &mut RobotDefinition) -> Result<()> {
        for (id, refs) in &self.programs {
            robot
                .programs
                .iter_mut()
                .find(|p| p.id == *id)
                .ok_or_else(|| anyhow::anyhow!("unknown program interface binding"))?
                .interfaces = refs.clone();
        }
        for program in &mut robot.programs {
            let mut exposed = self.clone();
            exposed.components.clear();
            exposed.programs.clear();
            exposed.can.retain(|i| program.interfaces.contains(&i.name));
            exposed
                .serial
                .retain(|i| program.interfaces.contains(&i.name));
            exposed
                .network
                .retain(|i| program.interfaces.contains(&i.name));
            program
                .environment
                .insert("ARENA_INTERFACES".into(), serde_json::to_string(&exposed)?);
        }
        Ok(())
    }
}

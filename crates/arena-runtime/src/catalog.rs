//! Explicit public configuration projection; never serialize program commands or environment.
use arena_config::LoadedPlatform;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Catalog {
    pub scene_id: String,
    pub robots: Vec<RobotDefinition>,
    pub device_models: Vec<DeviceModel>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct DeviceModel {
    #[serde(flatten)]
    pub definition: arena_devices::ModelDefinition,
    pub read_only: bool,
}
impl std::ops::Deref for DeviceModel {
    type Target = arena_devices::ModelDefinition;
    fn deref(&self) -> &Self::Target {
        &self.definition
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct RobotDefinition {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operator_profile: Option<arena_config::OperatorProfile>,
    #[serde(default)]
    pub camera_mounts: Vec<String>,
    #[serde(default)]
    pub electromagnets: Vec<arena_devices::link::ElectromagnetSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interfaces: Option<arena_config::InterfaceConfiguration>,
    pub instance_id: String,
    pub definition_id: String,
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual: Option<serde_json::Value>,
    #[serde(default)]
    pub joints: Vec<String>,
    pub can_buses: Vec<String>,
    pub serial_ports: Vec<String>,
    pub programs: Vec<Program>,
    pub motors: Vec<Motor>,
    pub imus: Vec<Receiver>,
    pub remotes: Vec<Receiver>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Program {
    #[serde(default)]
    pub interfaces: Vec<String>,
    pub id: String,
    pub depends_on: Vec<String>,
    pub critical: bool,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Motor {
    pub name: String,
    pub model: String,
    pub bus: String,
    pub id: u32,
    pub joint: String,
    #[serde(default)]
    pub feedback: FeedbackOptions,
}

/// Only the wire address and feedback scaling are part of the monitor API.
/// Keep actuator commands, calibration and controller options private.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct FeedbackOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub master_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_range_rad: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub velocity_range_rad_s: Option<f32>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Receiver {
    pub name: String,
    pub serial_port: String,
}
impl Catalog {
    /// A definition can have several live instances. Never overwrite their
    /// identities or drop adapter metadata missing from older stored records.
    pub(crate) fn merge_definitions(
        &mut self,
        definitions: &[RobotDefinition],
        authoritative: bool,
    ) {
        let same = |a: &RobotDefinition, b: &RobotDefinition| {
            a.definition_id == b.definition_id && a.version == b.version
        };
        if authoritative {
            self.robots
                .retain(|r| definitions.iter().any(|d| same(r, d)));
        }
        for definition in definitions {
            let mut found = false;
            for instance in self.robots.iter_mut().filter(|r| same(r, definition)) {
                found = true;
                let mut merged = definition.clone();
                merged.instance_id.clone_from(&instance.instance_id);
                merged.operator_profile = instance.operator_profile.or(merged.operator_profile);
                *instance = merged;
            }
            if !found {
                self.robots.push(definition.clone());
            }
        }
    }

    pub fn from_config(config: &LoadedPlatform) -> Self {
        let device_models = arena_devices::builtin_models()
            .into_iter()
            .map(|definition| DeviceModel {
                definition,
                read_only: true,
            })
            .collect();
        let mut robots: Vec<RobotDefinition> = config
            .robots
            .iter()
            .map(|r| {
                let d = &r.definition;
                RobotDefinition {
                    operator_profile: d.operator_profile,
                    electromagnets: d
                        .hardware
                        .as_ref()
                        .map(|h| h.electromagnets.clone())
                        .unwrap_or_default(),
                    interfaces: d.interfaces.clone(),
                    camera_mounts: std::fs::read_to_string(&r.prototype)
                        .ok()
                        .map(|text| crate::cameras::mounts(&text))
                        .unwrap_or_default(),
                    instance_id: r.instance.id.clone(),
                    definition_id: d.id.clone(),
                    version: d.version.clone(),
                    visual: crate::model_preview::visual(&r.prototype).ok().flatten(),
                    joints: d
                        .hardware
                        .as_ref()
                        .map(|h| h.devices.joints.clone())
                        .unwrap_or_default(),
                    can_buses: d.can_buses.clone(),
                    serial_ports: d.serial_ports.clone(),
                    programs: d
                        .programs
                        .iter()
                        .map(|p| Program {
                            interfaces: p.interfaces.clone(),
                            id: p.id.clone(),
                            depends_on: p.depends_on.clone(),
                            critical: p.critical,
                        })
                        .collect(),
                    motors: d
                        .hardware
                        .iter()
                        .flat_map(|h| h.devices.motors.iter())
                        .map(|m| Motor {
                            name: m.name.clone(),
                            model: m.model.clone(),
                            bus: m.bus.clone(),
                            id: m.id.into(),
                            joint: m.joint.clone(),
                            feedback: serde_json::from_value(m.protocol_config.clone())
                                .unwrap_or_default(),
                        })
                        .collect(),
                    imus: d
                        .hardware
                        .iter()
                        .flat_map(|h| h.imus.iter())
                        .map(|i| Receiver {
                            name: i.name.clone(),
                            serial_port: i.serial_port.clone(),
                        })
                        .collect(),
                    remotes: d
                        .hardware
                        .iter()
                        .flat_map(|h| h.remotes.iter())
                        .map(|i| Receiver {
                            name: i.name.clone(),
                            serial_port: i.serial_port.clone(),
                        })
                        .collect(),
                }
            })
            .collect();
        let infantry: RobotDefinition =
            serde_json::from_str(include_str!("../../../assets/robots/infantry/catalog.json"))
                .expect("embedded infantry catalog must be valid");
        if let Some(robot) = robots
            .iter_mut()
            .find(|r| r.definition_id == infantry.definition_id && r.version == infantry.version)
        {
            if robot.visual.is_none() {
                robot.visual = infantry.visual;
            }
        } else {
            robots.push(infantry);
        }
        Self {
            scene_id: config.scene.id.clone(),
            robots,
            device_models,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use arena_config::OperatorProfile;
    #[test]
    fn one_definition_updates_each_instance_without_losing_its_adapter() {
        let stored: RobotDefinition = serde_json::from_value(serde_json::json!({
            "definition_id":"carrier","version":"2","instance_id":"",
            "can_buses":["bus"],"serial_ports":[],"programs":[],"motors":[],"imus":[],"remotes":[]
        }))
        .unwrap();
        let mut catalog = Catalog {
            scene_id: String::new(),
            robots: vec![],
            device_models: vec![],
        };
        for id in ["first", "second"] {
            let mut r = stored.clone();
            r.instance_id = id.to_string();
            r.operator_profile = Some(OperatorProfile::DualArm);
            r.can_buses.clear();
            catalog.robots.push(r);
        }
        let mut other = stored.clone();
        other.version = Some("1".into());
        catalog.robots.push(other);
        catalog.merge_definitions(&[stored], true);
        assert_eq!(catalog.robots.len(), 2);
        for (r, id) in catalog.robots.iter().zip(["first", "second"]) {
            assert_eq!(r.instance_id, id);
            assert_eq!(r.can_buses, ["bus"]);
            assert!(matches!(r.operator_profile, Some(OperatorProfile::DualArm)));
        }
    }
}

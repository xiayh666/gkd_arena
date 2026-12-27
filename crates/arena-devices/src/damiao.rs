//! Authoring data. Mode is an initial drive setting, never the observed state.
use crate::MotorSpec;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
#[repr(u32)]
pub enum DamiaoMode {
    Mit = 1,
    PositionVelocity = 2,
    #[default]
    Velocity = 3,
    PositionForce = 4,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ServoSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub velocity_kp: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub velocity_ki: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_kp: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_ki: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub acceleration_rad_s2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deceleration_rad_s2: Option<f64>,
}
impl ServoSettings {
    pub(crate) fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DriveSettings {
    pub control_mode: DamiaoMode,
    #[serde(default, skip_serializing_if = "ServoSettings::is_empty")]
    pub servo: ServoSettings,
}
impl DriveSettings {
    pub fn validate(&self) -> Result<()> {
        let s = self.servo;
        for (field, value, allow_zero, max) in [
            ("velocity_kp", s.velocity_kp, false, 10000.),
            ("velocity_ki", s.velocity_ki, true, 10000.),
            ("position_kp", s.position_kp, false, 10000.),
            ("position_ki", s.position_ki, true, 10000.),
            ("acceleration_rad_s2", s.acceleration_rad_s2, false, 100000.),
            ("deceleration_rad_s2", s.deceleration_rad_s2, false, 100000.),
        ] {
            if let Some(v) = value {
                ensure!(
                    v.is_finite() && (v > 0. || allow_zero && v == 0.) && v <= max,
                    "invalid motor servo parameter {field}"
                );
            }
        }
        Ok(())
    }
}

/// Publish only the mode and the gains supplied by the author. The defaults
/// remain distinguishable from measured parameters in older assemblies.
pub fn damiao_drive(spec: &MotorSpec) -> Option<DriveSettings> {
    let options = &spec.protocol_config;
    if spec.model == "J6006" {
        return None;
    }
    if let Some(settings) = spec.drive {
        return settings.validate().ok().map(|()| settings);
    }
    if !matches!(spec.model.as_str(), "DM_J4310" | "DM_J4340" | "DM_J8009P")
        && options["mit"] != true
        && options["dm_queries"] != true
    {
        return None;
    }
    Some(DriveSettings {
        control_mode: if options["mit"] == true {
            DamiaoMode::Mit
        } else {
            DamiaoMode::Velocity
        },
        ..Default::default()
    })
}

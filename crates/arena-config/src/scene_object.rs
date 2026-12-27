//! Primitive scene solids shared by authoring and Webots world generation.
use crate::transform;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Geometry {
    Box { size_m: [f64; 3] },
    Sphere { radius_m: f64 },
    Cylinder { radius_m: f64, height_m: f64 },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SceneObject {
    pub id: String,
    pub geometry: Geometry,
    pub translation_m: [f64; 3],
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
    pub color: String,
    /// None is a fixed solid. Positive mass enables Webots dynamics.
    pub mass_kg: Option<f64>,
}
pub fn validate_objects(objects: &[SceneObject], ids: &mut BTreeSet<String>) -> Result<()> {
    ensure!(objects.len() <= 256, "at most 256 scene objects");
    for object in objects {
        ensure!(
            !object.id.is_empty()
                && object.id.len() <= 64
                && object
                    .id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
                && ids.insert(object.id.clone()),
            "invalid or duplicate scene object id"
        );
        transform::validate(
            object.roll_rad,
            object.pitch_rad,
            object.scale,
            Some(&object.geometry),
        )?;
        let dimension = |n: f64| n.is_finite() && n > 0. && n <= 1000.;
        ensure!(
            match object.geometry {
                Geometry::Box { size_m } => size_m.into_iter().all(dimension),
                Geometry::Sphere { radius_m } => dimension(radius_m),
                Geometry::Cylinder { radius_m, height_m } =>
                    dimension(radius_m) && dimension(height_m),
            },
            "object dimensions must be finite and in (0, 1000] meters"
        );
        ensure!(
            object
                .translation_m
                .iter()
                .all(|n| n.is_finite() && n.abs() <= 10000.)
                && object.yaw_rad.is_finite(),
            "invalid scene object pose"
        );
        ensure!(
            object
                .mass_kg
                .is_none_or(|m| m.is_finite() && m > 0. && m <= 1_000_000.),
            "invalid object mass"
        );
        ensure!(
            object.color.len() == 7
                && object.color.starts_with('#')
                && object.color[1..].bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid object color"
        );
    }
    Ok(())
}
impl SceneObject {
    pub fn webots_node(&self) -> String {
        let shape = match self.geometry {
            Geometry::Box { size_m: [x, y, z] } => format!("Box {{ size {x} {y} {z} }}"),
            Geometry::Sphere { radius_m } => {
                format!("Sphere {{ radius {radius_m} subdivision 3 }}")
            }
            Geometry::Cylinder { radius_m, height_m } => {
                format!("Cylinder {{ radius {radius_m} height {height_m} subdivision 32 }}")
            }
        };
        let color: Vec<_> = (1..7)
            .step_by(2)
            .map(|i| u8::from_str_radix(&self.color[i..i + 2], 16).unwrap() as f64 / 255.)
            .collect();
        let physics = self
            .mass_kg
            .map(|mass| format!("physics Physics {{ density -1 mass {mass} }}"))
            .unwrap_or_default();
        let [x, y, z] = self.translation_m;
        format!(
            "\nSolid {{ name {} translation {x} {y} {z} rotation 0 0 1 {} children [ Shape {{ appearance PBRAppearance {{ baseColor {} {} {} roughness 0.65 metalness 0 }} geometry {shape} }} ] boundingObject {shape} {physics} }}\n",
            serde_json::to_string(&self.id).unwrap(),
            self.yaw_rad,
            color[0],
            color[1],
            color[2]
        )
    }
}

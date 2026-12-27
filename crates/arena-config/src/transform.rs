//! Optional scene transforms. Omitting identity components keeps existing
//! scene serialization (including the revision hash) byte-for-byte stable.
use crate::Geometry;
use anyhow::{Result, ensure};

pub fn unit_scale() -> [f64; 3] {
    [1.; 3]
}

pub fn is_zero(angle: &f64) -> bool {
    *angle == 0.
}

pub fn is_unit_scale(scale: &[f64; 3]) -> bool {
    *scale == unit_scale()
}

pub fn is_identity(roll: f64, pitch: f64, scale: [f64; 3]) -> bool {
    is_zero(&roll) && is_zero(&pitch) && is_unit_scale(&scale)
}

pub fn validate(roll: f64, pitch: f64, scale: [f64; 3], shape: Option<&Geometry>) -> Result<()> {
    ensure!(
        roll.is_finite() && pitch.is_finite(),
        "roll and pitch must be finite"
    );
    ensure!(
        scale.iter().all(|s| (0.01..=100.).contains(s)),
        "scene scale must be between 0.01 and 100"
    );
    let [x, y, z] = scale;
    match shape {
        None => ensure!(x == y && y == z, "robot scale must be uniform"),
        Some(Geometry::Sphere { .. }) => ensure!(x == y && y == z, "sphere scale must be uniform"),
        Some(Geometry::Cylinder { .. }) => ensure!(x == y, "cylinder X and Y scales must match"),
        Some(Geometry::Box { .. }) => {}
    }
    Ok(())
}

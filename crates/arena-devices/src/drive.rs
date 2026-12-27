//! Output-shaft servo model. Inputs are continuous SI quantities, never CAN
//! words. Only the physics adapter can supply shaft motion and delivered torque.
use crate::{DecodedCommand, JointSample, ModelDefinition, ServoSettings};
use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Default, Debug, Clone, Copy, PartialEq)]
pub struct ShaftDrive {
    pub torque: f64,
    /// Local -d(torque)/d(speed) for implicit integration. Included in torque.
    pub damping: f64,
}
impl ShaftDrive {
    fn limited(effort: f64, damping: f64, peak: f64) -> Self {
        if !effort.is_finite() {
            return Self::default();
        }
        Self {
            torque: effort.clamp(-peak, peak),
            damping: if effort.abs() < peak { damping } else { 0. },
        }
    }
}

#[derive(Deserialize)]
struct Product {
    model: String,
    product_key: String,
    shaft_peak_nm: f64,
}
#[derive(Deserialize)]
struct Mechanics {
    fallback_nm: f64,
    products: Vec<Product>,
}
static MECHANICS: LazyLock<Mechanics> = LazyLock::new(|| {
    serde_json::from_str(include_str!("damiao-mechanics.json")).expect("bundled shaft limits")
});

/// Mechanical data from the product sheets. Model copies may specify their
/// own shaft limit. An uncharacterized board uses a conservative simulation
/// default, independent of the CAN encoder's torque range.
pub fn shaft_peak_nm(model: &ModelDefinition) -> f64 {
    model.torque_nm_at_limit.unwrap_or_else(|| {
        MECHANICS
            .products
            .iter()
            .find(|p| match &model.product_key {
                Some(key) => key == &p.product_key,
                None => model.name == p.model,
            })
            .map_or(MECHANICS.fallback_nm, |p| p.shaft_peak_nm)
    })
}

#[derive(Debug, Clone, Copy)]
struct Gains {
    v_kp: f64,
    v_ki: f64,
    p_kp: f64,
    p_ki: f64,
    accel: f64,
    decel: f64,
}
impl Gains {
    // Simulation tuning, not factory register values. No current loop,
    // electrical transients, thermal assumptions or phantom load feedback.
    fn new(s: ServoSettings, peak: f64) -> Self {
        let kp = (peak * 0.5).clamp(2., 12.);
        Self {
            v_kp: s.velocity_kp.unwrap_or(kp),
            v_ki: s.velocity_ki.unwrap_or(kp * 12.),
            p_kp: s.position_kp.unwrap_or(12.),
            p_ki: s.position_ki.unwrap_or(0.),
            accel: s.acceleration_rad_s2.unwrap_or(60.),
            decel: s.deceleration_rad_s2.unwrap_or(80.),
        }
    }
}

pub(crate) struct Servo {
    gains: Gains,
    peak: f64,
    max_speed: f64,
    last: Option<u64>,
    speed: f64,
    position_i: f64,
    velocity_i: f64,
}

fn pi(sum: &mut f64, error: f64, kp: f64, ki: f64, dt: f64, bound: f64) -> f64 {
    *sum = sum.clamp(-bound, bound);
    let p = kp * error;
    let delta = ki * dt * error;
    // Use the part of this step that fits. A saturated proportional term
    // leaves no room to accumulate, but opposite stored effort can unwind.
    let limit = (bound - p.abs()).max(0.);
    if delta > 0. && *sum < limit {
        *sum = (*sum + delta).min(limit);
    } else if delta < 0. && *sum > -limit {
        *sum = (*sum + delta).max(-limit);
    }
    p + *sum
}

fn ramp(previous: f64, target: f64, dt: f64, gains: Gains) -> f64 {
    if previous * target < 0. {
        let until_zero = previous.abs() / gains.decel;
        if until_zero < dt {
            return target.signum() * target.abs().min(gains.accel * (dt - until_zero));
        }
    }
    let limit = if previous * target < 0. || target.abs() < previous.abs() {
        gains.decel
    } else {
        gains.accel
    };
    previous + (target - previous).clamp(-limit * dt, limit * dt)
}

impl Servo {
    pub fn new(model: &ModelDefinition, settings: ServoSettings) -> Self {
        let peak = shaft_peak_nm(model);
        Self {
            gains: Gains::new(settings, peak),
            peak,
            max_speed: model.command_limit,
            last: None,
            speed: 0.,
            position_i: 0.,
            velocity_i: 0.,
        }
    }
    pub fn reset(&mut self, start: Option<u64>) {
        self.last = start;
        self.speed = 0.;
        self.position_i = 0.;
        self.velocity_i = 0.;
    }
    pub fn evaluate(
        &mut self,
        target: DecodedCommand,
        sample: JointSample,
        now: u64,
    ) -> ShaftDrive {
        // A repeated read of one physics sample cannot accumulate more error.
        let last = self.last.unwrap_or(now);
        let dt = now.saturating_sub(last) as f64 * 1e-9;
        self.last = Some(last.max(now));
        let gains = self.gains;
        let (speed, limit) = match target {
            DecodedCommand::Mit {
                position,
                velocity,
                kp,
                kd,
                feed,
            } => {
                let effort = kp * (position - sample.position_rad)
                    + kd * (velocity - sample.velocity_rad_s)
                    + feed;
                return ShaftDrive::limited(effort, kd, self.peak);
            }
            DecodedCommand::Setpoint { value, .. } => {
                let desired = value.clamp(-self.max_speed, self.max_speed);
                (ramp(self.speed, desired, dt, gains), self.peak)
            }
            DecodedCommand::Position {
                position,
                speed_limit,
                current_fraction,
            } => {
                let bound = self.max_speed.min(speed_limit);
                if current_fraction == 0. {
                    self.reset(Some(now));
                    return ShaftDrive::default();
                }
                let before = self.position_i;
                let desired = pi(
                    &mut self.position_i,
                    position - sample.position_rad,
                    gains.p_kp,
                    gains.p_ki,
                    dt,
                    bound,
                )
                .clamp(-bound, bound);
                let speed = ramp(self.speed, desired, dt, gains).clamp(-bound, bound);
                if speed != desired {
                    self.position_i = before;
                }
                // Without a measured current/torque curve, approximate the
                // current fraction as the same fraction of shaft peak torque.
                (speed, self.peak * current_fraction)
            }
            _ => return ShaftDrive::default(),
        };
        self.speed = speed;
        let effort = pi(
            &mut self.velocity_i,
            self.speed - sample.velocity_rad_s,
            gains.v_kp,
            gains.v_ki,
            dt,
            limit,
        );
        ShaftDrive::limited(effort, gains.v_kp, limit)
    }
}

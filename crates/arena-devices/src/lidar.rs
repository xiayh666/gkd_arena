//! MID-360-class simulated scans. Times are actual simulation sampling times, not fabricated sweeps.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
pub const SLICE_MS: i32 = 20;
pub const SCAN_NS: u64 = 100_000_000;
pub const POINTS_PER_SLICE: usize = 4000;
pub const MAX_POINTS: usize = 20_000;
pub const MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_AGE_NS: u64 = 1_000_000_000;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LidarSpec {
    pub name: String,
    pub device: String,
    pub horizontal_resolution: u32,
    pub vertical_resolution: u32,
    pub max_range_m: f64,
    pub interface: String,
    pub address: String,
    pub port: u16,
}
impl LidarSpec {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.name.is_empty()
                && self.name.len() <= 64
                && self
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "invalid lidar identifier"
        );
        ensure!(
            !self.device.is_empty() && !self.device.contains('\0'),
            "invalid lidar device name"
        );
        ensure!(
            (128..=2048).contains(&self.horizontal_resolution)
                && (2..=128).contains(&self.vertical_resolution)
                && self.horizontal_resolution * self.vertical_resolution <= 131072,
            "invalid MID360 depth sampling resolution"
        );
        ensure!(
            (self.vertical_resolution as f64) < 104.0 * self.horizontal_resolution as f64 / 360.0,
            "vertical sampling must be less than horizontal sampling * 104 / 360 (Webots constraint)"
        );
        ensure!(
            self.max_range_m.is_finite() && self.max_range_m > 0.1 && self.max_range_m <= 70.,
            "MID360 maximum range must be in (0.1, 70] meters"
        );
        ensure!(
            matches!(self.address.as_str(), "127.0.0.1" | "::1") && self.port > 0,
            "lidar requires a robot-local loopback TCP endpoint"
        );
        Ok(())
    }
    pub fn url(&self) -> String {
        format!(
            "http://{}:{}/lidars/{}/scan.json",
            if self.address == "::1" {
                "[::1]"
            } else {
                &self.address
            },
            self.port,
            self.name
        )
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Point {
    pub xyz_m: [f32; 3],
    pub offset_ns: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Imu {
    pub time_ns: u64,
    pub gyro_rad_s: [f64; 3],
    pub acceleration_g: [f64; 3],
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scan {
    pub schema_version: u32,
    pub generation: [u8; 16],
    pub sequence: u64,
    pub sampled_ns: u64,
    pub begin_ns: u64,
    pub end_ns: u64,
    pub points: Vec<Point>,
    /// Version 2: trusted max-range endpoints with no return, never obstacles.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub free_rays: Vec<Point>,
    pub imu: Vec<Imu>,
}
impl Scan {
    pub fn validate(&self, generation: &[u8; 16], now: u64) -> Result<()> {
        ensure!(
            matches!(self.schema_version, 1 | 2)
                && (self.schema_version == 2 || self.free_rays.is_empty())
                && &self.generation == generation,
            "lidar scan generation/version mismatch"
        );
        ensure!(
            self.sampled_ns <= now && now - self.sampled_ns <= MAX_AGE_NS,
            "lidar scan expired"
        );
        ensure!(
            self.end_ns >= self.begin_ns && self.end_ns - self.begin_ns <= SCAN_NS + 20_000_000,
            "invalid lidar scan times"
        );
        ensure!(
            self.points.len().saturating_add(self.free_rays.len()) <= MAX_POINTS
                && !self.imu.is_empty()
                && self.imu.len() <= 1000,
            "lidar scan exceeds bounded capacity"
        );
        for point in self.points.iter().chain(&self.free_rays) {
            ensure!(
                point.xyz_m.iter().all(|v| v.is_finite())
                    && u64::from(point.offset_ns) <= self.end_ns - self.begin_ns,
                "invalid lidar point coordinates or acquisition time"
            );
        }
        ensure!(
            self.points
                .windows(2)
                .all(|p| p[0].offset_ns <= p[1].offset_ns)
                && self
                    .free_rays
                    .windows(2)
                    .all(|p| p[0].offset_ns <= p[1].offset_ns),
            "nonmonotonic lidar stream"
        );
        let mut previous = None;
        for imu in &self.imu {
            ensure!(
                imu.time_ns
                    >= if self.schema_version == 2 {
                        self.begin_ns.saturating_sub(500_000_000)
                    } else {
                        self.begin_ns
                    }
                    && imu.time_ns <= self.end_ns
                    && previous.is_none_or(|p| imu.time_ns > p)
                    && imu
                        .gyro_rad_s
                        .iter()
                        .chain(imu.acceleration_g.iter())
                        .all(|v| v.is_finite()),
                "invalid lidar IMU sample or time"
            );
            previous = Some(imu.time_ns);
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    // Sensor timestamps and non-finite values cannot be laundered into valid navigation input.
    #[test]
    fn scan_freshness_and_point_time() {
        let mut s = Scan {
            free_rays: vec![],
            schema_version: 1,
            generation: [1; 16],
            sequence: 1,
            sampled_ns: 100,
            begin_ns: 10,
            end_ns: 20,
            points: vec![Point {
                xyz_m: [1., 0., 0.],
                offset_ns: 10,
            }],
            imu: vec![Imu {
                time_ns: 20,
                gyro_rad_s: [0.; 3],
                acceleration_g: [0., 0., 1.],
            }],
        };
        assert!(s.validate(&[1; 16], 100).is_ok());
        assert!(s.validate(&[2; 16], 100).is_err());
        assert!(s.validate(&[1; 16], 101 + MAX_AGE_NS).is_err());
        s.points[0].offset_ns = 11;
        assert!(s.validate(&[1; 16], 100).is_err());
        s.points[0].offset_ns = 10;
        s.points[0].xyz_m[0] = f32::INFINITY;
        assert!(s.validate(&[1; 16], 100).is_err());
    }
}

#[cfg(test)]
mod free_ray_tests {
    use super::*;
    // 未命中仅在v2启用，非有限端点不能伪装成可信自由证据。
    #[test]
    fn explicit_miss_requires_version_and_valid_endpoint() {
        let mut scan = Scan {
            schema_version: 2,
            generation: [1; 16],
            sequence: 1,
            sampled_ns: 100,
            begin_ns: 10,
            end_ns: 20,
            points: vec![],
            free_rays: vec![Point {
                xyz_m: [30., 0., 0.],
                offset_ns: 10,
            }],
            imu: vec![Imu {
                time_ns: 20,
                gyro_rad_s: [0.; 3],
                acceleration_g: [0., 0., 1.],
            }],
        };
        assert!(scan.validate(&[1; 16], 100).is_ok());
        scan.schema_version = 1;
        assert!(scan.validate(&[1; 16], 100).is_err());
        scan.schema_version = 2;
        scan.free_rays[0].xyz_m[0] = f32::NAN;
        assert!(scan.validate(&[1; 16], 100).is_err());
    }
}

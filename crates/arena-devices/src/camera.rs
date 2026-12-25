//! Bounded, generation-scoped latest camera frames, independent from motor feedback.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{io::Read, path::Path};
pub const MAX_JPEG: usize = 16 * 1024 * 1024;
pub const HEADER: usize = 60;
pub const MAX_AGE_NS: u64 = 1_000_000_000;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CameraSpec {
    pub name: String,
    pub device: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub interface: String,
    pub address: String,
    pub port: u16,
}
impl CameraSpec {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.name.is_empty()
                && self.name.len() <= 64
                && self
                    .name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "invalid camera identifier"
        );
        ensure!(
            !self.device.is_empty() && !self.device.contains('\0'),
            "invalid camera device name"
        );
        ensure!(
            (1..=1920).contains(&self.width)
                && (1..=1080).contains(&self.height)
                && self.fps.is_finite()
                && self.fps > 0.
                && self.fps <= 60.,
            "enabled camera supports up to 1920x1080 at 60fps"
        );
        ensure!(
            matches!(self.address.as_str(), "127.0.0.1" | "::1") && self.port > 0,
            "camera stream requires a robot-local loopback TCP endpoint"
        );
        Ok(())
    }
    pub fn base_url(&self) -> String {
        format!(
            "http://{}:{}/cameras/{}",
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
pub struct Frame<'a> {
    pub generation: [u8; 16],
    pub sequence: u64,
    pub sampled_ns: u64,
    pub simulation_time_s: f64,
    pub width: u32,
    pub height: u32,
    pub jpeg: &'a [u8],
}
impl Frame<'_> {
    pub fn encode(&self) -> Result<Vec<u8>> {
        ensure!(
            self.width > 0
                && self.width <= 1920
                && self.height > 0
                && self.height <= 1080
                && self.simulation_time_s.is_finite(),
            "invalid camera frame metadata"
        );
        ensure!(
            self.jpeg.len() <= MAX_JPEG
                && self.jpeg.starts_with(&[255, 216])
                && self.jpeg.ends_with(&[255, 217]),
            "invalid JPEG frame"
        );
        let mut out = b"ARENAC01".to_vec();
        out.extend(self.generation);
        out.extend(self.sequence.to_le_bytes());
        out.extend(self.sampled_ns.to_le_bytes());
        out.extend(self.simulation_time_s.to_le_bytes());
        out.extend(self.width.to_le_bytes());
        out.extend(self.height.to_le_bytes());
        out.extend((self.jpeg.len() as u32).to_le_bytes());
        out.extend(self.jpeg);
        Ok(out)
    }
    pub fn decode<'a>(bytes: &'a [u8], generation: &[u8; 16], now: u64) -> Result<Frame<'a>> {
        ensure!(
            bytes.len() >= HEADER && bytes.len() <= HEADER + MAX_JPEG && &bytes[..8] == b"ARENAC01",
            "invalid camera frame envelope"
        );
        ensure!(&bytes[8..24] == generation, "camera generation mismatch");
        let f = Frame {
            generation: *generation,
            sequence: u64::from_le_bytes(bytes[24..32].try_into()?),
            sampled_ns: u64::from_le_bytes(bytes[32..40].try_into()?),
            simulation_time_s: f64::from_le_bytes(bytes[40..48].try_into()?),
            width: u32::from_le_bytes(bytes[48..52].try_into()?),
            height: u32::from_le_bytes(bytes[52..56].try_into()?),
            jpeg: &bytes[HEADER..],
        };
        ensure!(
            u32::from_le_bytes(bytes[56..60].try_into()?) as usize == f.jpeg.len(),
            "camera payload length mismatch"
        );
        ensure!(
            f.sampled_ns <= now && now - f.sampled_ns <= MAX_AGE_NS,
            "camera frame expired"
        );
        ensure!(
            f.width > 0
                && f.width <= 1920
                && f.height > 0
                && f.height <= 1080
                && f.simulation_time_s.is_finite()
                && f.jpeg.starts_with(&[255, 216])
                && f.jpeg.ends_with(&[255, 217]),
            "invalid camera frame"
        );
        Ok(f)
    }
}
pub fn read(path: &Path) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    std::fs::File::open(path)?
        .take((HEADER + MAX_JPEG + 1) as u64)
        .read_to_end(&mut data)?;
    ensure!(
        data.len() <= HEADER + MAX_JPEG,
        "camera frame exceeds limit"
    );
    Ok(data)
}
#[cfg(test)]
mod tests {
    use super::*;
    // A stale source, old generation, corrupt dimensions and truncated image are never served.
    #[test]
    fn frame_scope_and_freshness() {
        let image = [255, 216, 1, 2, 255, 217];
        let f = Frame {
            generation: [7; 16],
            sequence: 5,
            sampled_ns: 100,
            simulation_time_s: 2.,
            width: 10,
            height: 20,
            jpeg: &image,
        };
        let bytes = f.encode().unwrap();
        assert_eq!(Frame::decode(&bytes, &[7; 16], 101).unwrap().sequence, 5);
        assert!(Frame::decode(&bytes, &[8; 16], 101).is_err());
        assert!(Frame::decode(&bytes, &[7; 16], 100 + MAX_AGE_NS + 1).is_err());
        assert!(Frame::decode(&bytes, &[7; 16], 99).is_err());
        assert!(Frame::decode(&bytes[..bytes.len() - 1], &[7; 16], 101).is_err());
        let mut bad = bytes;
        bad[48..52].copy_from_slice(&0u32.to_le_bytes());
        assert!(Frame::decode(&bad, &[7; 16], 101).is_err());
    }
}

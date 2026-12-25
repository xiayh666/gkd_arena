//! One startup readback before physical stepping, never a live frontend subscription.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::path::Path;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pose {
    translation_m: [f64; 3],
    rotation: [f64; 9],
}
pub fn matches(instance: &arena_config::RobotInstance, path: &Path) -> Result<Option<bool>> {
    use std::io::Read;
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.take(4097).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 4096, "invalid initial pose snapshot size");
    let pose: Pose =
        serde_json::from_slice(&bytes).context("invalid Webots initial pose snapshot")?;
    let (s, c) = instance.yaw_rad.sin_cos();
    let expected = [c, -s, 0., s, c, 0., 0., 0., 1.];
    Ok(Some(
        pose.translation_m
            .iter()
            .zip(instance.translation_m)
            .all(|(a, b)| a.is_finite() && (a - b).abs() < 1e-6)
            && pose
                .rotation
                .iter()
                .zip(expected)
                .all(|(a, b)| a.is_finite() && (a - b).abs() < 1e-6),
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    // 同时检查平移和完整旋转，尚未写入的快照必须继续等待。
    #[test]
    fn validates_actual_initial_pose_without_polling_the_world() {
        let path = std::env::temp_dir().join(format!("arena-initial-{}", crate::generation()));
        let instance:arena_config::RobotInstance=serde_json::from_value(serde_json::json!({"id":"robot","robot":"fixture","translation_m":[1,2,3],"yaw_rad":std::f64::consts::FRAC_PI_2})).unwrap();
        assert_eq!(matches(&instance, &path).unwrap(), None);
        std::fs::write(
            &path,
            br#"{"translation_m":[1,2,3],"rotation":[0,-1,0,1,0,0,0,0,1]}"#,
        )
        .unwrap();
        assert_eq!(matches(&instance, &path).unwrap(), Some(true));
        std::fs::write(
            &path,
            br#"{"translation_m":[1,2,4],"rotation":[0,-1,0,1,0,0,0,0,1]}"#,
        )
        .unwrap();
        assert_eq!(matches(&instance, &path).unwrap(), Some(false));
        std::fs::write(
            &path,
            br#"{"translation_m":[1,2,3],"rotation":[1,0,0,0,1,0,0,0,1]}"#,
        )
        .unwrap();
        assert_eq!(matches(&instance, &path).unwrap(), Some(false));
        std::fs::remove_file(path).unwrap();
    }
}

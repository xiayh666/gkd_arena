//! Ephemeral local-planning mission, bound to one live robot/LIO session.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{fs::OpenOptions, io::Write, os::unix::fs::OpenOptionsExt, path::Path};

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub samples: usize,
    pub steps: usize,
    pub dt: f64,
    pub temperature: f64,
    pub noise: f64,
    pub noise_correlation_s: f64,
    pub noise_forward_scale: f64,
    pub noise_lateral_scale: f64,
    pub blocked_confirmation_s: f64,
    pub max_speed: f64,
    pub acceleration: f64,
    pub pointcloud_ignore_radius: f64,
    pub pointcloud_density_radius: f64,
    pub pointcloud_min_neighbors: usize,
    pub radius: f64,
    pub margin: f64,
    pub tolerance: f64,
    pub lookahead: f64,
    pub corridor: f64,
    pub corridor_enabled: bool,
    pub debug_overlap_stop: bool,
    pub goal_weight: f64,
    pub running_goal_weight: f64,
    pub path_weight: f64,
    pub terminal_velocity_weight: f64,
    pub smoothness_weight: f64,
    pub effort_weight: f64,
    pub obstacle_weight: f64,
    pub velocity_pid_enabled: bool,
    pub velocity_pid_kp: f64,
    pub velocity_pid_ki: f64,
    pub velocity_pid_kd: f64,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            samples: 512,
            steps: 28,
            dt: 0.1,
            temperature: 0.3,
            noise: 0.6,
            noise_correlation_s: 0.7,
            noise_forward_scale: 0.35,
            noise_lateral_scale: 0.25,
            blocked_confirmation_s: 1.5,
            max_speed: 0.8,
            acceleration: 1.0,
            pointcloud_ignore_radius: 0.,
            pointcloud_density_radius: 0.15,
            pointcloud_min_neighbors: 0,
            radius: 0.38,
            margin: 0.08,
            tolerance: 0.18,
            lookahead: 1.5,
            corridor: 2.0,
            corridor_enabled: true,
            debug_overlap_stop: false,
            goal_weight: 12.0,
            running_goal_weight: 2.0,
            path_weight: 3.0,
            terminal_velocity_weight: 2.0,
            smoothness_weight: 0.08,
            effort_weight: 0.05,
            obstacle_weight: 0.08,
            velocity_pid_enabled: true,
            velocity_pid_kp: 0.5,
            velocity_pid_ki: 0.,
            velocity_pid_kd: 0.,
        }
    }
}
impl Config {
    pub fn validate(&self) -> Result<()> {
        let c = self;
        ensure!(
            c.pointcloud_min_neighbors <= 100,
            "invalid density neighbor count"
        );
        ensure!(
            (64..=2048).contains(&c.samples) && (8..=64).contains(&c.steps),
            "invalid MPPI sample count or prediction steps"
        );
        for (value, low, high) in [
            (c.dt, 0.025, 0.2),
            (c.temperature, 0.001, 10.0),
            (c.noise, 0.001, 3.0),
            (c.noise_correlation_s, 0.025, 5.0),
            (c.noise_forward_scale, 0.01, 2.0),
            (c.noise_lateral_scale, 0.01, 2.0),
            (c.blocked_confirmation_s, 0.1, 10.0),
            (c.max_speed, 0.05, 3.0),
            (c.acceleration, 0.1, 3.0),
            (c.radius, 0.1, 2.0),
            (c.pointcloud_ignore_radius, 0., 2.),
            (c.pointcloud_density_radius, 0.01, 2.),
            (c.tolerance, 0.05, 0.5),
            (c.lookahead, 0.2, 4.0),
            (c.corridor, 0.5, 10.0),
            (c.goal_weight, 0., 1000.),
            (c.running_goal_weight, 0., 1000.),
            (c.path_weight, 0., 1000.),
            (c.terminal_velocity_weight, 0., 1000.),
            (c.smoothness_weight, 0., 1000.),
            (c.effort_weight, 0., 1000.),
            (c.obstacle_weight, 0., 1000.),
            (c.velocity_pid_kp, 0., 10.),
            (c.velocity_pid_ki, 0., 10.),
            (c.velocity_pid_kd, 0., 10.),
        ] {
            ensure!(
                value.is_finite() && (low..=high).contains(&value),
                "invalid local planner configuration"
            );
        }
        ensure!(
            c.margin.is_finite() && c.margin >= 0.,
            "invalid local planner margin"
        );
        ensure!(
            !c.corridor_enabled || c.corridor > 2. * c.radius,
            "corridor is narrower than robot clearance"
        );
        Ok(())
    }
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub runtime_generation: String,
    pub generation: [u8; 16],
    pub source_epoch: u64,
    pub resets: u64,
    pub enabled: bool,
    #[serde(default)]
    pub expected_mission_id: Option<String>,
    #[serde(default)]
    pub expected_config_revision: Option<u64>,
    #[serde(default)]
    pub route: Vec<[f64; 2]>,
    #[serde(default)]
    pub config: Config,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Mission {
    pub id: String,
    #[serde(default)]
    pub config_revision: u64,
    pub enabled: bool,
    pub generation: [u8; 16],
    pub source_epoch: u64,
    pub resets: u64,
    pub route: Vec<[f64; 2]>,
    pub config: Config,
}
impl Request {
    fn validate(&self) -> Result<()> {
        let c = &self.config;
        ensure!(
            !self.enabled || (2..=256).contains(&self.route.len()),
            "route requires 2..256 ordered points"
        );
        ensure!(
            self.route.len() <= 256
                && self
                    .route
                    .iter()
                    .flatten()
                    .all(|v| v.is_finite() && v.abs() < 1e6),
            "invalid route points"
        );
        c.validate()?;
        ensure!(
            !self.enabled
                || self
                    .route
                    .windows(2)
                    .all(|p| (p[0][0] - p[1][0]).hypot(p[0][1] - p[1][1]) > 0.01),
            "adjacent route points must be distinct"
        );
        Ok(())
    }
}
pub fn set(
    root: &Path,
    status: &arena_core::RuntimeStatus,
    robot: &str,
    request: Request,
) -> Result<Mission> {
    request.validate()?;
    let r = status
        .scene
        .robots
        .iter()
        .find(|r| r.instance_id == robot)
        .context("unknown robot")?;
    let isolation = r
        .isolation
        .as_ref()
        .context("robot environment is not running")?;
    ensure!(
        isolation.generation == request.runtime_generation,
        "robot environment changed; refresh navigation"
    );
    if request.enabled {
        let view = crate::navigation::view(root, status, robot);
        let snapshot = view.snapshot.context("navigation is not ready")?;
        ensure!(
            snapshot.state == "tracking"
                && snapshot.generation == Some(request.generation)
                && snapshot.source_epoch == request.source_epoch
                && snapshot.resets == request.resets,
            "LIO session changed; refresh navigation"
        );
        ensure!(
            snapshot.support_grid.is_some(),
            "navigation program has not provided ground support"
        );
    }
    let parent = root
        .join(&status.scene.id)
        .join(&isolation.generation)
        .join(robot)
        .join("work");
    let canonical_root = root.canonicalize()?;
    let canonical_parent = parent.canonicalize()?;
    ensure!(
        canonical_parent == canonical_root.join(parent.strip_prefix(root)?),
        "unexpected robot work-directory symlink"
    );
    let existing = if request.expected_mission_id.is_some() {
        use std::io::Read;
        let mut bytes = Vec::new();
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(parent.join("route-mission.json"))?
            .take(65537)
            .read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= 65536, "mission capacity exceeded");
        Some(serde_json::from_slice::<Mission>(&bytes)?)
    } else {
        None
    };
    let mission = merge_request(request, existing)?;
    let temporary = parent.join(format!(
        ".{}-{}.tmp",
        mission.id,
        arena_devices::link::now_ns()
    ));
    let result = (|| -> Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&temporary)?;
        file.write_all(&serde_json::to_vec(&mission)?)?;
        std::fs::rename(&temporary, parent.join("route-mission.json"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result?;
    Ok(mission)
}

fn merge_request(request: Request, existing: Option<Mission>) -> Result<Mission> {
    let (id, config_revision) = if let Some(expected) = &request.expected_mission_id {
        let current = existing.context("navigation mission no longer exists")?;
        ensure!(
            request.enabled && current.enabled && current.id == *expected,
            "navigation mission changed; refresh before tuning"
        );
        ensure!(
            request.expected_config_revision == Some(current.config_revision),
            "configuration revision conflict; refresh before tuning"
        );
        ensure!(
            current.generation == request.generation
                && current.source_epoch == request.source_epoch
                && current.resets == request.resets
                && current.route == request.route,
            "tuning cannot change localization session or route"
        );
        (
            current.id,
            current
                .config_revision
                .checked_add(1)
                .context("configuration revision exhausted")?,
        )
    } else {
        ensure!(
            request.expected_config_revision.is_none(),
            "mission identity required for tuning"
        );
        (format!("route-{}", arena_devices::link::now_ns()), 0)
    };
    Ok(Mission {
        id,
        config_revision,
        enabled: request.enabled,
        generation: request.generation,
        source_epoch: request.source_epoch,
        resets: request.resets,
        route: request.route,
        config: request.config,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Request {
        Request {
            runtime_generation: "one".into(),
            generation: [1; 16],
            source_epoch: 1,
            resets: 0,
            enabled: true,
            expected_mission_id: None,
            expected_config_revision: None,
            route: vec![[0., 0.], [1., 0.]],
            config: Config::default(),
        }
    }
    // 调参必须保留任务和路线身份，版本变化只反映配置更新。
    #[test]
    fn tuning_keeps_mission_identity_and_rejects_stale_versions() {
        let original = merge_request(request(), None).unwrap();
        let id = original.id.clone();
        let mut update = request();
        update.expected_mission_id = Some(id.clone());
        update.expected_config_revision = Some(0);
        update.config.samples = 1024;
        let revised = merge_request(update, Some(original)).unwrap();
        assert_eq!(revised.id, id);
        assert_eq!(revised.config_revision, 1);
        assert_eq!(revised.config.samples, 1024);
        let mut stale = request();
        stale.expected_mission_id = Some(id);
        stale.expected_config_revision = Some(0);
        assert!(merge_request(stale, Some(revised)).is_err());
    }
    // 调参不能趁机替换路线或恢复已被取消的任务。
    #[test]
    fn tuning_rejects_route_changes_and_cancelled_missions() {
        let original = merge_request(request(), None).unwrap();
        let mut update = request();
        update.expected_mission_id = Some(original.id.clone());
        update.expected_config_revision = Some(0);
        update.route[1] = [2., 0.];
        assert!(merge_request(update, Some(original)).is_err());
        let mut original = merge_request(request(), None).unwrap();
        original.enabled = false;
        let mut update = request();
        update.expected_mission_id = Some(original.id.clone());
        update.expected_config_revision = Some(0);
        assert!(merge_request(update, Some(original)).is_err());
    }
    // 拒绝过量计算与无效浮点，允许明确关闭某一软代价，碰撞判据不受权重影响。
    #[test]
    fn validates_sampling_and_cost_parameters() {
        let mut config = Config {
            margin: 0.4,
            corridor: 0.8,
            ..Config::default()
        };
        assert!(config.validate().is_ok());
        config.margin = 25.;
        assert!(config.validate().is_ok());
        config.margin = f64::INFINITY;
        assert!(config.validate().is_err());
        config.margin = -0.1;
        assert!(config.validate().is_err());
        config.margin = 0.;
        config.path_weight = 0.;
        assert!(config.validate().is_ok());
        config.samples = 4096;
        assert!(config.validate().is_err());
        config.samples = 512;
        config.temperature = f64::NAN;
        assert!(config.validate().is_err());
    }
    // 拒绝退化路线和窄于足迹的通道，而不是让MPPI带病启动。
    #[test]
    fn validates_route_and_footprint_contract() {
        let mut request = Request {
            runtime_generation: "one".into(),
            generation: [1; 16],
            source_epoch: 1,
            resets: 0,
            enabled: true,
            expected_mission_id: None,
            expected_config_revision: None,
            route: vec![[0., 0.], [1., 0.]],
            config: Config::default(),
        };
        assert!(request.validate().is_ok());
        request.route[1] = [0., 0.];
        assert!(request.validate().is_err());
        request.route[1] = [1., 0.];
        request.config.corridor = 0.5;
        assert!(request.validate().is_err());
    }

    // 旧配置默认保留走廊限制，关闭时窄走廊不再限制实际足迹。
    #[test]
    fn corridor_toggle_defaults_on_and_round_trips_off() {
        let legacy: Config = serde_json::from_str("{}").unwrap();
        assert!(legacy.corridor_enabled);
        let mut config = Config {
            corridor_enabled: false,
            corridor: 0.5,
            ..Config::default()
        };
        assert!(config.validate().is_ok());
        let saved: Config = serde_json::from_value(serde_json::to_value(&config).unwrap()).unwrap();
        assert!(!saved.corridor_enabled);
        config.corridor_enabled = true;
        assert!(config.validate().is_err());
    }

    // 走廊开关是当前任务的可热更新参数，不得换路线或任务身份。
    #[test]
    fn corridor_toggle_tunes_existing_mission() {
        let original = merge_request(request(), None).unwrap();
        let mut update = request();
        update.expected_mission_id = Some(original.id.clone());
        update.expected_config_revision = Some(0);
        update.config.corridor_enabled = false;
        let revised = merge_request(update, Some(original)).unwrap();
        assert!(!revised.config.corridor_enabled);
        assert_eq!(revised.config_revision, 1);
    }
}

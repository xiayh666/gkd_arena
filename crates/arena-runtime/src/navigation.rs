//! Only the current robot's bounded public navigation result is readable here.
use serde::{Deserialize, Serialize};
use std::{
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    time::{Duration, SystemTime},
};
const LIMIT: u64 = 4 * 1024 * 1024;
#[derive(Debug, Deserialize, Serialize, PartialEq)]
pub struct Grid {
    pub resolution: f64,
    pub origin: [f64; 2],
    pub width: usize,
    pub height: usize,
    pub data: Vec<i8>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct DenoiseTimings {
    pub features: f64,
    pub network: f64,
    pub total: f64,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct DenoiseResult {
    pub generation: [u8; 16],
    pub resets: u64,
    pub source_epoch: u64,
    pub sequence: u64,
    pub time_ns: u64,
    pub map_revision: u64,
    pub position_m: Option<[f64; 3]>,
    pub orientation_xyzw: Option<[f64; 4]>,
    #[serde(default)]
    pub trajectory: Vec<[f64; 3]>,
    pub raw_grid: Grid,
    pub grid: Grid,
    pub raw_hit_cells: usize,
    pub removed_cells: usize,
    pub kept_hit_cells: usize,
    pub unconfirmed_cells: usize,
    pub evidence_points: usize,
    pub model_candidates: usize,
    pub model_sha256: String,
    pub threshold: f64,
    pub model_resolution: f64,
    pub timings_ms: DenoiseTimings,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Denoise {
    pub state: String,
    pub reason: Option<String>,
    pub result: Option<DenoiseResult>,
}
fn optional_denoise<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Denoise>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).ok())
}
#[derive(Debug, Deserialize, Serialize)]
pub struct NativeControlLink {
    pub state: String,
    pub transport: String,
    pub reason: Option<String>,
    pub command_enabled: bool,
    pub control_source: Option<String>,
    pub robot_state: Option<String>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct RouteChart {
    pub route: Vec<[f64; 2]>,
    pub half_width: f64,
    pub quads: Vec<[[f64; 2]; 4]>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct InflationCostGrid {
    pub resolution: f64,
    pub origin: [f64; 2],
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Planning {
    pub inflation_cost_grid: Option<InflationCostGrid>,
    pub route_chart: Option<RouteChart>,
    pub path_source: Option<String>,
    pub fallback_reason: Option<String>,
    pub fallback_state: Option<String>,
    pub config: Option<crate::route_mission::Config>,
    pub config_revision: Option<u64>,
    pub state: String,
    pub control_link: Option<NativeControlLink>,
    pub reason: Option<String>,
    pub mission_id: Option<String>,
    pub generation: Option<[u8; 16]>,
    pub source_epoch: Option<u64>,
    pub resets: Option<u64>,
    pub sequence: Option<u64>,
    pub time_ns: Option<u64>,
    pub goal: Option<[f64; 2]>,
    pub local_goal: Option<[f64; 2]>,
    pub effective_goal: Option<[f64; 2]>,
    pub controller_goal: Option<[f64; 2]>,
    pub effective_samples: Option<f64>,
    pub valid_samples: Option<usize>,
    pub total_samples: Option<usize>,
    pub sampling: Option<String>,
    #[serde(default)]
    pub local_path: Vec<[f64; 2]>,
    #[serde(default)]
    pub sample_validity: Vec<bool>,
    pub remaining_distance: Option<f64>,
    pub compute_ms: Option<f64>,
    pub command_world: [f64; 3],
    #[serde(default)]
    pub route: Vec<[f64; 2]>,
    #[serde(default)]
    pub trajectory: Vec<[f64; 2]>,
    #[serde(default)]
    pub sample_trajectories: Vec<Vec<[f64; 2]>>,
}
fn optional_planning<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Planning>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).ok())
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Clearing {
    pub enabled: bool,
    pub raw_rays: usize,
    pub free_rays: usize,
    pub geometry_points: usize,
    pub cleared_samples: usize,
    pub map_revision: u64,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct MapWindow {
    pub center_xy: [f64; 2],
    pub radius_m: f64,
    pub local_max_age_s: f64,
    pub global_max_age_s: f64,
    pub map_revision: u64,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Snapshot {
    pub schema_version: u32,
    #[serde(default)]
    pub clearing: Option<Clearing>,
    pub state: String,
    #[serde(default)]
    pub resets: u64,
    #[serde(default)]
    pub source_epoch: u64,
    #[serde(default)]
    pub input_skipped_scans: u64,
    #[serde(default)]
    pub imu_bridged_gaps: u64,
    #[serde(default, deserialize_with = "optional_denoise")]
    pub denoise: Option<Denoise>,
    #[serde(default, deserialize_with = "optional_planning")]
    pub planning: Option<Planning>,
    #[serde(default)]
    pub local_grid: Option<Grid>,
    #[serde(default)]
    pub global_grid: Option<Grid>,
    #[serde(default)]
    pub map_window: Option<MapWindow>,
    #[serde(default)]
    pub current_obstacle_grid: Option<Grid>,
    pub support_grid: Option<Grid>,
    pub generation: Option<[u8; 16]>,
    pub sequence: Option<u64>,
    pub time_ns: Option<u64>,
    pub position_m: Option<[f64; 3]>,
    pub orientation_xyzw: Option<[f64; 4]>,
    pub grid: Option<Grid>,
    #[serde(default)]
    pub pointcloud: Vec<[f64; 3]>,
    #[serde(default)]
    pub trajectory: Vec<[f64; 3]>,
}
#[derive(Debug, Serialize)]
pub struct View {
    pub available: bool,
    pub reason: &'static str,
    pub runtime_generation: Option<String>,
    pub snapshot: Option<Snapshot>,
}
impl View {
    pub fn unavailable(reason: &'static str) -> Self {
        Self {
            available: false,
            reason,
            runtime_generation: None,
            snapshot: None,
        }
    }
}
fn read(path: &Path) -> Option<Snapshot> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file()
        || metadata.len() > LIMIT
        || SystemTime::now()
            .duration_since(metadata.modified().ok()?)
            .ok()?
            > Duration::from_secs(2)
    {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT {
        return None;
    }
    let mut snapshot: Snapshot = serde_json::from_slice(&bytes).ok()?;
    if snapshot.schema_version != 1
        || ![
            "tracking",
            "initializing",
            "insufficient_matches",
            "invalid_input",
            "input_stale",
        ]
        .contains(&snapshot.state.as_str())
        || snapshot.pointcloud.len() > 8000
        || snapshot.trajectory.len() > 3000
    {
        return None;
    }
    if snapshot.state != "tracking" {
        return Some(Snapshot {
            grid: None,
            denoise: None,
            planning: None,
            current_obstacle_grid: None,
            support_grid: None,
            local_grid: None,
            global_grid: None,
            map_window: None,
            pointcloud: vec![],
            trajectory: vec![],
            ..snapshot
        });
    }
    if snapshot.generation.is_none()
        || snapshot.sequence.is_none()
        || snapshot.time_ns.is_none()
        || snapshot.position_m.is_none()
    {
        return None;
    }
    if snapshot
        .position_m
        .iter()
        .flatten()
        .chain(snapshot.pointcloud.iter().flatten())
        .chain(snapshot.trajectory.iter().flatten())
        .any(|v| !v.is_finite() || v.abs() > 1e9)
    {
        return None;
    }
    let q = snapshot.orientation_xyzw?;
    if (q.iter().map(|v| v * v).sum::<f64>() - 1.).abs() > 0.001 {
        return None;
    }
    if !valid_grid(snapshot.grid.as_ref()?) {
        return None;
    }
    if snapshot
        .current_obstacle_grid
        .as_ref()
        .is_some_and(|g| !valid_grid(g))
    {
        snapshot.current_obstacle_grid = None;
    }
    if !valid_window_layers(&snapshot) {
        snapshot.local_grid = None;
        snapshot.global_grid = None;
        snapshot.map_window = None;
    }
    if snapshot
        .support_grid
        .as_ref()
        .is_some_and(|grid| !valid_grid(grid))
    {
        snapshot.support_grid = None;
    }
    if snapshot
        .planning
        .as_ref()
        .is_some_and(|plan| !valid_planning(plan, &snapshot))
    {
        snapshot.planning = None;
    }
    if snapshot
        .denoise
        .as_ref()
        .is_some_and(|denoise| !valid_denoise(denoise, &snapshot))
    {
        snapshot.denoise = Some(Denoise {
            state: "unavailable".into(),
            reason: Some("invalid_result".into()),
            result: None,
        });
    }
    Some(snapshot)
}
fn valid_planning(plan: &Planning, snapshot: &Snapshot) -> bool {
    let states = [
        "idle",
        "planning",
        "localization_lost",
        "blocked",
        "waiting_for_observation",
        "recovering",
        "following_route",
        "approaching",
        "reached",
        "approached",
    ];
    if plan.inflation_cost_grid.as_ref().is_some_and(|grid| {
        grid.width == 0
            || grid.height == 0
            || grid.width.checked_mul(grid.height) != Some(grid.data.len())
            || grid.data.len() > 250_000
            || !grid.resolution.is_finite()
            || !(0.025..=1.).contains(&grid.resolution)
            || grid.origin.iter().any(|v| !v.is_finite() || v.abs() > 1e6)
    }) || plan.route_chart.as_ref().is_some_and(|chart| {
        chart.route.len() < 2
            || chart.route.len() > 3
            || chart.quads.len() != chart.route.len() - 1
            || !chart.half_width.is_finite()
            || chart.half_width <= 0.
            || chart.half_width > 10.
            || chart
                .route
                .iter()
                .flatten()
                .chain(chart.quads.iter().flatten().flatten())
                .any(|v| !v.is_finite() || v.abs() > 1e6)
    }) || !states.contains(&plan.state.as_str())
        || plan.route.len() > 256
        || plan.local_path.len() > 128
        || (!plan.sample_validity.is_empty()
            && plan.sample_validity.len() != plan.sample_trajectories.len())
        || plan.total_samples.is_some_and(|n| n > 2048)
        || plan
            .valid_samples
            .zip(plan.total_samples)
            .is_some_and(|(v, n)| v > n)
        || plan
            .effective_samples
            .is_some_and(|n| !n.is_finite() || n < 1. || n > 2048.)
        || plan.sampling.as_ref().is_some_and(|v| v.len() > 64)
        || plan.trajectory.len() > 64
        || plan.sample_trajectories.len() > 16
        || plan.sample_trajectories.iter().any(|v| v.len() > 64)
        || plan
            .command_world
            .iter()
            .any(|v| !v.is_finite() || v.abs() > 3.)
        || plan
            .route
            .iter()
            .flatten()
            .chain(plan.trajectory.iter().flatten())
            .chain(plan.sample_trajectories.iter().flatten().flatten())
            .chain(plan.local_path.iter().flatten())
            .chain(plan.controller_goal.iter().flatten())
            .chain(plan.goal.iter().flatten())
            .chain(plan.local_goal.iter().flatten())
            .chain(plan.effective_goal.iter().flatten())
            .any(|v| !v.is_finite() || v.abs() > 1e6)
        || plan
            .remaining_distance
            .is_some_and(|v| !v.is_finite() || v < 0.)
        || plan
            .compute_ms
            .is_some_and(|v| !v.is_finite() || !(0. ..=5000.).contains(&v))
        || plan.config.as_ref().is_some_and(|c| c.validate().is_err())
        || plan
            .path_source
            .as_deref()
            .is_some_and(|s| !["route", "astar", "astar_cached"].contains(&s))
        || plan.fallback_reason.as_ref().is_some_and(|s| s.len() > 128)
        || plan.fallback_state.as_deref().is_some_and(|s| {
            ![
                "path_found",
                "following_cached_path",
                "no_local_path",
                "invalid_start",
                "search_limit",
            ]
            .contains(&s)
        })
        || plan.mission_id.as_ref().is_some_and(|s| s.len() > 128)
        || plan.reason.as_ref().is_some_and(|s| s.len() > 128)
    {
        return false;
    }
    if ["idle", "planning", "localization_lost"].contains(&plan.state.as_str()) {
        return plan.command_world == [0.; 3] && plan.trajectory.is_empty();
    }
    plan.generation == snapshot.generation
        && plan.source_epoch == Some(snapshot.source_epoch)
        && plan.resets == Some(snapshot.resets)
        && plan
            .sequence
            .zip(snapshot.sequence)
            .is_some_and(|(a, b)| a <= b)
        && snapshot
            .time_ns
            .zip(plan.time_ns)
            .is_some_and(|(now, t)| now.checked_sub(t).is_some_and(|age| age <= 300_000_000))
        && (!matches!(
            plan.state.as_str(),
            "blocked" | "reached" | "approached" | "recovering" | "waiting_for_observation"
        ) || plan.command_world == [0.; 3])
}
fn valid_denoise(denoise: &Denoise, snapshot: &Snapshot) -> bool {
    if denoise.state != "ready" {
        return ["pending", "unavailable"].contains(&denoise.state.as_str())
            && denoise.result.is_none()
            && denoise.reason.as_deref().is_none_or(|r| {
                [
                    "waiting_for_current_frame",
                    "evidence_unavailable_or_capacity",
                    "inference_failed",
                    "invalid_or_incomplete_evidence",
                ]
                .contains(&r)
            });
    }
    let Some(result) = &denoise.result else {
        return false;
    };
    let raw = &result.raw_grid;
    let cleaned = &result.grid;
    if Some(result.generation) != snapshot.generation
        || result.resets != snapshot.resets
        || result.source_epoch != snapshot.source_epoch
        || snapshot.sequence.is_none_or(|v| result.sequence > v)
        || snapshot
            .time_ns
            .and_then(|time| time.checked_sub(result.time_ns))
            .is_none_or(|age| age > 1_000_000_000)
        || (Some(result.sequence) == snapshot.sequence
            && (Some(result.time_ns) != snapshot.time_ns || snapshot.grid.as_ref() != Some(raw)))
        || !valid_grid(raw)
        || !valid_grid(cleaned)
        || (raw.width, raw.height, raw.origin, raw.resolution)
            != (
                cleaned.width,
                cleaned.height,
                cleaned.origin,
                cleaned.resolution,
            )
        || result.model_sha256.len() != 64
        || !result.model_sha256.bytes().all(|v| v.is_ascii_hexdigit())
        || !result.threshold.is_finite()
        || !(0.0..=1.0).contains(&result.threshold)
        || (result.model_resolution - 0.1).abs() > 1e-9
        || !result.model_resolution.is_finite()
        || result.trajectory.len() > 3000
        || result
            .position_m
            .iter()
            .flatten()
            .chain(result.trajectory.iter().flatten())
            .any(|v| !v.is_finite() || v.abs() > 1e9)
        || result.orientation_xyzw.is_some_and(|q| {
            (q.iter().map(|v| v * v).sum::<f64>() - 1.0).abs() > 0.001
                || q.iter().any(|v| !v.is_finite())
        })
        || result.evidence_points > 120_000
        || result.evidence_points == 0
        || result.model_candidates > 1_000_000
        || [
            &result.timings_ms.features,
            &result.timings_ms.network,
            &result.timings_ms.total,
        ]
        .iter()
        .any(|v| !v.is_finite() || **v < 0.0 || **v > 15_000.0)
    {
        return false;
    }
    let mut raw_hits = 0;
    let mut kept = 0;
    let mut removed = 0;
    for (&a, &b) in raw.data.iter().zip(&cleaned.data) {
        if a == 100 {
            raw_hits += 1;
            if b == 100 {
                kept += 1;
            } else if b == -1 {
                removed += 1;
            } else {
                return false;
            }
        } else if a != b {
            return false;
        }
    }
    result.raw_hit_cells == raw_hits
        && result.kept_hit_cells == kept
        && result.removed_cells == removed
        && result.unconfirmed_cells <= kept
}

fn valid_window_layers(s: &Snapshot) -> bool {
    let (Some(w), Some(local), Some(global)) = (&s.map_window, &s.local_grid, &s.global_grid)
    else {
        return s.map_window.is_none() && s.local_grid.is_none() && s.global_grid.is_none();
    };
    valid_grid(local)
        && valid_grid(global)
        && w.center_xy.iter().all(|v| v.is_finite() && v.abs() <= 1e9)
        && w.radius_m.is_finite()
        && w.radius_m > 0.
        && w.local_max_age_s.is_finite()
        && w.local_max_age_s > 0.
        && w.global_max_age_s.is_finite()
        && w.global_max_age_s >= w.local_max_age_s
        && s.position_m.is_some_and(|p| {
            (p[0] - w.center_xy[0]).abs() < 1e-6 && (p[1] - w.center_xy[1]).abs() < 1e-6
        })
        && s.clearing
            .as_ref()
            .is_none_or(|c| c.map_revision == w.map_revision)
}
fn valid_grid(g: &Grid) -> bool {
    g.origin.iter().all(|v| v.is_finite() && v.abs() <= 1e9)
        && g.width > 0
        && g.height > 0
        && g.width <= 4096
        && g.height <= 4096
        && g.width.checked_mul(g.height) == Some(g.data.len())
        && g.data.len() <= 1_000_000
        && (0.01..=1.).contains(&g.resolution)
        && g.data.iter().all(|v| [-1, 0, 100].contains(v))
}
pub fn view(root: &Path, status: &arena_core::RuntimeStatus, robot: &str) -> View {
    let Some(r) = status.scene.robots.iter().find(|r| r.instance_id == robot) else {
        return View::unavailable("unknown_robot");
    };
    if !r.environment_running
        || !r.programs.iter().any(|p| {
            p.id == "navigation"
                && matches!(
                    p.phase,
                    arena_core::ProgramPhase::Running | arena_core::ProgramPhase::Starting
                )
        })
    {
        return View::unavailable("not_running");
    }
    let Some(isolation) = &r.isolation else {
        return View::unavailable("not_running");
    };
    let path = root
        .join(&status.scene.id)
        .join(&isolation.generation)
        .join(&r.instance_id)
        .join("work/navigation.json");
    let Some(snapshot) = read(&path) else {
        return View::unavailable("waiting_or_stale");
    };
    View {
        available: true,
        reason: "ok",
        runtime_generation: Some(isolation.generation.clone()),
        snapshot: Some(snapshot),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn file() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "arena-nav-{}-{}.json",
            std::process::id(),
            arena_robot_runtime::generation()
        ));
        std::fs::write(&path,br#"{"schema_version":1,"state":"tracking","generation":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"sequence":1,"time_ns":1,"position_m":[0,0,0],"orientation_xyzw":[0,0,0,1],"grid":{"resolution":0.05,"origin":[0,0],"width":2,"height":1,"data":[0,100]},"private_extra":"not projected"}"#).unwrap();
        path
    }
    // 只投影公开字段，损坏尺寸或类别不得作为有效地图发往前端。
    #[test]
    fn validates_and_projects_public_result() {
        let p = file();
        let result = read(&p).unwrap();
        assert!(
            !serde_json::to_string(&result)
                .unwrap()
                .contains("private_extra")
        );
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["grid"]["data"] = serde_json::json!([0, 1]);
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).is_none());
        std::fs::remove_file(p).unwrap();
    }
    // 分区视图成组发布、撤销，损坏附加视图不污染原合成地图。
    #[test]
    fn projects_window_layers_and_withdraws_invalid_or_untracked_layers() {
        let p = file();
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["local_grid"] = raw["grid"].clone();
        raw["global_grid"] = raw["grid"].clone();
        raw["map_window"] = serde_json::json!({"center_xy":[0,0],"radius_m":1,"local_max_age_s":5,"global_max_age_s":600,"map_revision":1});
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).unwrap().map_window.is_some());
        raw["map_window"]["center_xy"] = serde_json::json!([1, 0]);
        std::fs::write(&p, raw.to_string()).unwrap();
        let out = read(&p).unwrap();
        assert!(out.map_window.is_none() && out.local_grid.is_none() && out.global_grid.is_none());
        assert!(out.grid.is_some());
        raw["map_window"]["center_xy"] = serde_json::json!([0, 0]);
        raw["state"] = serde_json::json!("input_stale");
        std::fs::write(&p, raw.to_string()).unwrap();
        let out = read(&p).unwrap();
        assert!(
            out.grid.is_none()
                && out.local_grid.is_none()
                && out.global_grid.is_none()
                && out.map_window.is_none()
        );
        std::fs::remove_file(p).unwrap();
    }
    // 规划结果只允许同会话且新鲜的轨迹；错误规划不影响原观测地图。
    #[test]
    fn validates_local_plan_identity_and_rejects_stale_commands() {
        let p = file();
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["planning"] = serde_json::json!({"state":"following_route","generation":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"source_epoch":0,"resets":0,"sequence":1,"time_ns":1,"command_world":[0.1,0,0],"route":[[0,0],[1,0]],"trajectory":[[0.01,0]]});
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).unwrap().planning.is_some());
        raw["planning"]["source_epoch"] = serde_json::json!(7);
        std::fs::write(&p, raw.to_string()).unwrap();
        let snapshot = read(&p).unwrap();
        assert!(snapshot.planning.is_none());
        assert!(snapshot.grid.is_some());
        std::fs::remove_file(p).unwrap();
    }
    // 等待观测/优化恢复具有独立状态，必须零命令；诊断不可用无限大值或错配样本掩盖。
    #[test]
    fn separates_waiting_recovery_and_bounds_sampling_diagnostics() {
        let p = file();
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["planning"] = serde_json::json!({"state":"waiting_for_observation","generation":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"source_epoch":0,"resets":0,"sequence":1,"time_ns":1,"command_world":[0,0,0],"route":[[0,0],[1,0]],"trajectory":[],"sample_trajectories":[]});
        for state in ["waiting_for_observation", "recovering", "blocked"] {
            raw["planning"]["state"] = serde_json::json!(state);
            std::fs::write(&p, raw.to_string()).unwrap();
            assert_eq!(read(&p).unwrap().planning.unwrap().state, state);
        }
        raw["planning"]["command_world"] = serde_json::json!([0.1, 0, 0]);
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).unwrap().planning.is_none());
        raw["planning"]["command_world"] = serde_json::json!([0, 0, 0]);
        raw["planning"]["effective_samples"] = serde_json::json!(1.5);
        raw["planning"]["valid_samples"] = serde_json::json!(100);
        raw["planning"]["total_samples"] = serde_json::json!(512);
        std::fs::write(&p, raw.to_string()).unwrap();
        assert_eq!(
            read(&p).unwrap().planning.unwrap().effective_samples,
            Some(1.5)
        );
        raw["planning"]["sample_validity"] = serde_json::json!([true]);
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).unwrap().planning.is_none());
        std::fs::remove_file(p).unwrap();
    }
    #[test]
    fn inflation_grid_is_forwarded_and_invalid_shape_rejected() {
        let p = file();
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["planning"] = serde_json::json!({"state":"planning","generation":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"source_epoch":0,"resets":0,"sequence":1,"time_ns":1,"command_world":[0,0,0],"inflation_cost_grid":{"resolution":0.1,"origin":[0,0],"width":2,"height":1,"data":[1,255]}});
        std::fs::write(&p, raw.to_string()).unwrap();
        assert_eq!(
            read(&p)
                .unwrap()
                .planning
                .unwrap()
                .inflation_cost_grid
                .unwrap()
                .data,
            vec![1, 255]
        );
        raw["planning"]["inflation_cost_grid"]["width"] = serde_json::json!(3);
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).unwrap().planning.is_none());
        std::fs::remove_file(p).unwrap();
    }
    // 符号链接、过期结果与初始化状态不能泄漏文件或沿用旧图。
    #[test]
    fn rejects_symlink_stale_and_clears_nontracking() {
        let p = file();
        let link = p.with_extension("link");
        std::os::unix::fs::symlink(&p, &link).unwrap();
        assert!(read(&link).is_none());
        let f = std::fs::File::open(&p).unwrap();
        f.set_times(
            std::fs::FileTimes::new().set_modified(SystemTime::now() - Duration::from_secs(3)),
        )
        .unwrap();
        assert!(read(&p).is_none());
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["state"] = serde_json::json!("input_stale");
        std::fs::write(&p, raw.to_string()).unwrap();
        assert!(read(&p).unwrap().grid.is_none());
        std::fs::remove_file(link).unwrap();
        std::fs::remove_file(p).unwrap();
    }
    // 旧旁路字段即使残留在输出文件中，也不能再公开为当前障碍图或控制指令。
    #[test]
    fn ignores_withdrawn_planner_fields() {
        let p = file();
        let mut raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        raw["costmap"] = raw["grid"].clone();
        raw["navigation"] = serde_json::json!({"state":"navigating","velocity_world":[1,0]});
        std::fs::write(&p, raw.to_string()).unwrap();
        let result = serde_json::to_value(read(&p).unwrap()).unwrap();
        assert!(result.get("costmap").is_none());
        assert!(result.get("navigation").is_none());
        assert!(result.get("grid").is_some());
        std::fs::remove_file(p).unwrap();
    }
    // 同帧结果允许撤销命中为未知；跨代次、增加命中和篡改统计不能隐藏原始图。
    #[test]
    fn validates_denoise_identity_geometry_and_subset() {
        let p = file();
        let mut source: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
        let mut cleaned = source["grid"].clone();
        cleaned["data"] = serde_json::json!([0, -1]);
        source["denoise"] = serde_json::json!({"state":"ready","result":{
            "generation":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"resets":0,"source_epoch":0,"sequence":1,"time_ns":1,"map_revision":1,
            "raw_grid":source["grid"],"grid":cleaned,"raw_hit_cells":1,"removed_cells":1,"kept_hit_cells":0,"unconfirmed_cells":0,
            "evidence_points":20,"model_candidates":1,"model_sha256":"e2eed92b265a75baa76896aedbec0e9567c40c078bcfc06c7b666e0f78838660","threshold":0.2,"model_resolution":0.1,
            "timings_ms":{"features":1.0,"network":1.0,"total":2.0},"internal_points":"must not escape"
        }});
        std::fs::write(&p, source.to_string()).unwrap();
        let valid = read(&p).unwrap();
        assert_eq!(valid.denoise.as_ref().unwrap().state, "ready");
        assert!(
            !serde_json::to_string(&valid)
                .unwrap()
                .contains("internal_points")
        );
        for (field, bad) in [
            ("source_epoch", serde_json::json!(1)),
            ("resets", serde_json::json!(1)),
            ("removed_cells", serde_json::json!(2)),
            ("sequence", serde_json::json!(2)),
        ] {
            let mut invalid = source.clone();
            invalid["denoise"]["result"][field] = bad;
            std::fs::write(&p, invalid.to_string()).unwrap();
            let parsed = read(&p).unwrap();
            assert!(parsed.grid.is_some());
            assert_eq!(parsed.denoise.unwrap().state, "unavailable");
        }
        source["denoise"]["result"]["grid"]["data"] = serde_json::json!([100, -1]);
        std::fs::write(&p, source.to_string()).unwrap();
        assert_eq!(read(&p).unwrap().denoise.unwrap().state, "unavailable");
        source["denoise"] = serde_json::json!("malformed");
        std::fs::write(&p, source.to_string()).unwrap();
        let parsed = read(&p).unwrap();
        assert!(parsed.grid.is_some());
        assert!(parsed.denoise.is_none());
        std::fs::remove_file(p).unwrap();
    }
}

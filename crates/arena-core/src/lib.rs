//! Management contracts: process health is distinct from simulation readiness.
use serde::{Deserialize, Serialize};

pub const API_VERSION: u32 = 1;
pub const CONFIG_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ScenePhase {
    Configured,
    Starting,
    SoftwareRunning,
    Running,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Health {
    pub api_version: u32,
    pub service: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RobotStatus {
    pub instance_id: String,
    pub definition_id: String,
    pub program_ids: Vec<String>,
    pub programs_running: bool,
    pub devices_ready: bool,
    #[serde(default)]
    pub environment_running: bool,
    #[serde(default)]
    pub phase: RobotPhase,
    #[serde(default)]
    pub programs: Vec<ProgramStatus>,
    #[serde(default)]
    pub isolation: Option<IsolationStatus>,
    #[serde(default)]
    pub failure: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneStatus {
    pub id: String,
    pub phase: ScenePhase,
    pub robots: Vec<RobotStatus>,
    pub physics_running: bool,
    pub competition_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeStatus {
    pub api_version: u32,
    pub capabilities: Vec<String>,
    pub scene: SceneStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RobotPhase {
    #[default]
    Configured,
    Starting,
    Running,
    Safe,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProgramPhase {
    #[default]
    Stopped,
    Starting,
    Running,
    Backoff,
    Exited,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgramStatus {
    pub id: String,
    pub phase: ProgramPhase,
    pub namespace_pid: Option<u32>,
    pub restart_count: u32,
    pub last_exit_code: Option<i32>,
    pub error: Option<String>,
    #[serde(default)]
    pub scheduling: Option<SchedulingStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchedulingStatus {
    pub requested: String,
    pub realtime: bool,
    pub policy: i32,
    pub priority: i32,
    pub degraded_reason: Option<String>,
    #[serde(default)]
    pub cpu_affinity: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IsolationStatus {
    pub generation: String,
    pub namespaces: std::collections::BTreeMap<String, String>,
    pub can_buses: Vec<String>,
    pub serial_ports: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Operation {
    pub id: String,
    pub state: OperationState,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OperationState {
    Queued,
    Running,
    Completed,
    Failed,
}

/// A receiver is wired in the robot definition, independent of scene/competition type.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum RemoteRequest {
    Claim,
    Send {
        lease: String,
        sequence: u64,
        values: [i32; 13],
    },
    Release {
        lease: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteReply {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lease: Option<String>,
    pub lease_timeout_ms: u64,
    pub frame_timeout_ms: u64,
}

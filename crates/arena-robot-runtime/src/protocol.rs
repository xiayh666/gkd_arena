use arena_config::RobotDefinition;
use arena_core::{IsolationStatus, ProgramStatus, RobotPhase};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bootstrap {
    pub generation: String,
    #[serde(default)]
    pub context: LogContext,
    pub host_namespaces: BTreeMap<String, String>,
    pub definition: RobotDefinition,
    #[serde(default)]
    pub device_link: Option<arena_devices::link::ControllerConfig>,
    #[serde(default)]
    pub scheduled_programs: std::collections::BTreeSet<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Request {
    pub id: u64,
    pub action: Action,
    #[serde(default)]
    pub context: LogContext,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    StartAll,
    StopAll,
    Start {
        program: String,
    },
    Stop {
        program: String,
    },
    Restart {
        program: String,
    },
    Remote {
        receiver: String,
        values: Option<[i32; 13]>,
        expires_ns: u64,
    },
    Shutdown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub phase: RobotPhase,
    pub programs: Vec<ProgramStatus>,
    pub isolation: IsolationStatus,
    pub failure: Option<String>,
    pub alive: bool,
    #[serde(default)]
    pub devices_ready: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Snapshot { snapshot: Snapshot },
    Reply { id: u64, error: Option<String> },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LogContext {
    pub operation_id: Option<String>,
    pub scene_id: String,
    pub robot_id: String,
    pub generation: String,
}

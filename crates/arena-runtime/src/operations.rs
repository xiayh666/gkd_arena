//! Transport-independent operation admission, execution and result tracking.
use anyhow::{Context, ensure};
use arena_config::LoadedPlatform;
use arena_core::{
    Operation, OperationState, RemoteReply, RemoteRequest, RobotPhase, RuntimeStatus,
};
use arena_devices::link;
use arena_robot_runtime::{Options, SceneRuntime, SharedStatus};
use std::{
    collections::BTreeMap,
    fmt,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[derive(Debug, Clone)]
pub enum Command {
    Start,
    Stop,
    Program {
        robot: String,
        program: String,
        action: ProgramAction,
    },
}
#[derive(Debug, Clone, Copy)]
pub enum ProgramAction {
    Start,
    Stop,
    Restart,
}
impl ProgramAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Restart => "restart",
        }
    }
}
impl Command {
    fn action(&self) -> &'static str {
        match self {
            Self::Start => "scene_start",
            Self::Stop => "scene_stop",
            Self::Program { action, .. } => action.as_str(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OperationError {
    Busy,
    Closing,
    Unavailable,
    UnknownProgram,
    UnknownOperation,
    NoExecutor,
}
impl fmt::Display for OperationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Busy => "wait for the current lifecycle operation to finish",
            Self::Closing => "runtime is shutting down; new operations are not accepted",
            Self::Unavailable => {
                "runtime failed unexpectedly; restart the service before submitting more operations"
            }
            Self::UnknownProgram => "unknown robot or program",
            Self::UnknownOperation => "operation is not present in this runtime generation",
            Self::NoExecutor => "submit requires an active Tokio runtime",
        })
    }
}
impl std::error::Error for OperationError {}

struct Lease {
    token: String,
    deadline: u64,
    sequence: u64,
}

#[derive(Default)]
struct Startup {
    cancel: Arc<AtomicBool>,
    stop: Option<String>,
}

#[derive(Default)]
struct State {
    startup: Option<Startup>,
    records: BTreeMap<String, Operation>,
    leases: BTreeMap<(String, String), Lease>,
    busy: bool,
    closing: bool,
    unavailable: bool,
}

#[derive(Clone)]
pub struct Operations {
    storage: Option<Arc<arena_storage::Postgres>>,
    navigation_root: std::path::PathBuf,
    catalog: Arc<Mutex<crate::catalog::Catalog>>,
    project: Arc<Result<Mutex<crate::project::ProjectStore>, String>>,
    loaded_scene: Arc<Mutex<(String, String)>>,
    runtime: Arc<Mutex<SceneRuntime>>,
    shared: SharedStatus,
    state: Arc<Mutex<State>>,
    next: Arc<AtomicU64>,
    generation: String,
    receivers: Arc<Mutex<std::collections::BTreeSet<(String, String)>>>,
}
impl Operations {
    /// Open database directories before resolving any legacy project/library/scene files.
    pub fn open(
        path: &std::path::Path,
        options: Options,
        storage: Option<Arc<arena_storage::Postgres>>,
        import: Option<serde_json::Value>,
    ) -> anyhow::Result<Self> {
        let (path, platform) = arena_config::load_platform(path)?;
        if platform.catalog.is_some() {
            anyhow::ensure!(
                import.is_none(),
                "database directory is already initialized; bootstrap using the legacy source configuration"
            );
            let db = storage.clone().ok_or_else(|| {
                anyhow::anyhow!(
                    "PostgreSQL is required for this project; start with ARENA_DATABASE_URL"
                )
            })?;
            let project = crate::project::ProjectStore::open_database(
                &path,
                platform,
                &options.state_directory,
                db,
            )?;
            let initial = project.initial("");
            let document = project.document(&initial.0)?;
            let config = project.validate(&document.key, &document.document)?;
            Ok(Self::from_project(config, options, storage, Ok(project)))
        } else {
            let result =
                Self::with_storage_and_import(arena_config::load(path)?, options, storage, import);
            result.validate_storage()?;
            Ok(result)
        }
    }
    pub fn directory(&self) -> anyhow::Result<serde_json::Value> {
        self.storage
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("directory requires PostgreSQL"))?
            .directory()
    }
    pub fn new(config: LoadedPlatform, options: Options) -> Self {
        Self::with_storage(config, options, None)
    }
    pub fn with_storage(
        config: LoadedPlatform,
        options: Options,
        storage: Option<Arc<arena_storage::Postgres>>,
    ) -> Self {
        Self::with_storage_and_import(config, options, storage, None)
    }
    pub fn with_storage_and_import(
        config: LoadedPlatform,
        options: Options,
        storage: Option<Arc<arena_storage::Postgres>>,
        import: Option<serde_json::Value>,
    ) -> Self {
        let project = if config.platform.require_database && storage.is_none() {
            Err(anyhow::anyhow!(
                "PostgreSQL is required for this project; start with ARENA_DATABASE_URL"
            ))
        } else {
            crate::project::ProjectStore::new(&config, &options.state_directory).and_then(
                |mut p| {
                    if let Some(db) = &storage {
                        p.enable_database(db.clone(), &config, import.as_ref())?;
                    }
                    Ok(p)
                },
            )
        };
        Self::from_project(config, options, storage, project)
    }
    fn from_project(
        config: LoadedPlatform,
        options: Options,
        storage: Option<Arc<arena_storage::Postgres>>,
        mut project: anyhow::Result<crate::project::ProjectStore>,
    ) -> Self {
        let loaded_scene = project
            .as_ref()
            .map(|p| p.initial(&config.scene.id))
            .unwrap_or_default();
        let config = if storage.is_some() {
            match project
                .as_ref()
                .map_err(|e| anyhow::anyhow!("{e:#}"))
                .and_then(|p| {
                    p.document(&loaded_scene.0)
                        .and_then(|d| p.validate(&d.key, &d.document))
                }) {
                Ok(config) => config,
                Err(error) => {
                    project = Err(error);
                    config
                }
            }
        } else {
            config
        };
        let receivers = config
            .robots
            .iter()
            .flat_map(|r| {
                r.definition
                    .hardware
                    .iter()
                    .flat_map(|h| h.remotes.iter())
                    .map(|remote| (r.instance.id.clone(), remote.name.clone()))
            })
            .collect();
        let catalog = Arc::new(Mutex::new(crate::catalog::Catalog::from_config(&config)));
        let project = Arc::new(project.map(Mutex::new).map_err(|e| format!("{e:#}")));
        let navigation_root = options.state_directory.clone();
        let runtime = SceneRuntime::new(config, options);
        Self {
            storage,
            navigation_root,
            catalog,
            project,
            loaded_scene: Arc::new(Mutex::new(loaded_scene)),
            receivers: Arc::new(Mutex::new(receivers)),
            shared: runtime.shared.clone(),
            runtime: Arc::new(Mutex::new(runtime)),
            state: Arc::new(Mutex::new(State::default())),
            next: Arc::new(AtomicU64::new(1)),
            generation: arena_robot_runtime::generation(),
        }
    }

    pub fn catalog(&self) -> anyhow::Result<crate::catalog::Catalog> {
        let mut catalog = lock(&self.catalog).clone();
        if let Ok(store) = self.project_store() {
            let definitions = lock(store).catalog_definitions()?;
            catalog.merge_definitions(&definitions, self.storage.is_some());
        }
        if let Ok(store) = self.project_store() {
            let store = lock(store);
            for definition in &mut catalog.robots {
                if let Ok(document) = store.programs(&arena_config::definition_key(
                    &definition.definition_id,
                    definition.version.as_deref(),
                )) {
                    definition.programs = document
                        .programs
                        .into_iter()
                        .map(|p| crate::catalog::Program {
                            interfaces: p.interfaces,
                            id: p.id,
                            depends_on: p.depends_on,
                            critical: p.critical,
                        })
                        .collect();
                }
            }
        }
        {
            let models = self.device_models()?;
            catalog.device_models = models
                .models
                .into_iter()
                .map(|e| crate::catalog::DeviceModel {
                    definition: e.definition,
                    read_only: e.read_only,
                })
                .collect();
        }
        Ok(catalog)
    }

    pub fn validate_storage(&self) -> anyhow::Result<()> {
        self.project_store().map(|_| ())
    }
    fn project_store(&self) -> anyhow::Result<&Mutex<crate::project::ProjectStore>> {
        self.project
            .as_ref()
            .as_ref()
            .map_err(|e| anyhow::anyhow!("{e}"))
    }
    pub fn create_robot(
        &self,
        request: crate::project::robot_directory::Create,
    ) -> anyhow::Result<serde_json::Value> {
        lock(self.project_store()?).create_robot(request)
    }
    pub fn robot_usage(&self, key: &str) -> anyhow::Result<serde_json::Value> {
        let mut usage = lock(self.project_store()?).robot_usage(key)?;
        usage["loaded"] =
            serde_json::json!(lock(&self.runtime).configuration().robots.iter().any(|r| {
                arena_config::definition_key(&r.definition.id, r.definition.version.as_deref())
                    == key
            }));
        Ok(usage)
    }
    pub fn delete_robot(
        &self,
        key: &str,
        request: crate::project::robot_directory::Delete,
    ) -> anyhow::Result<()> {
        let state = lock(&self.state);
        anyhow::ensure!(
            !state.busy && !state.closing && !state.unavailable,
            "runtime is busy or unavailable (conflict)"
        );
        let mut store = lock(self.project_store()?);
        anyhow::ensure!(
            !lock(&self.runtime).configuration().robots.iter().any(
                |r| arena_config::definition_key(&r.definition.id, r.definition.version.as_deref())
                    == key
            ),
            "robot belongs to loaded scene (conflict)"
        );
        store.delete_robot(key, request)
    }
    pub fn variants(&self, key: &str) -> anyhow::Result<Vec<crate::variants::Variant>> {
        lock(self.project_store()?).variants(key)
    }
    pub fn delete_variant(
        &self,
        key: &str,
        id: &str,
        request: crate::variants::Delete,
    ) -> anyhow::Result<()> {
        lock(self.project_store()?).delete_variant(key, id, request)
    }
    pub fn save_variant(
        &self,
        key: &str,
        id: &str,
        request: crate::variants::Save,
    ) -> anyhow::Result<crate::variants::Variant> {
        lock(self.project_store()?).save_variant(key, id, request)
    }
    pub fn device_models(&self) -> anyhow::Result<crate::device_models::Document> {
        if let Some(store) = &self.storage {
            return crate::device_models::database_document(store);
        }
        lock(self.project_store()?).device_models()
    }
    pub fn device_model_details(&self, name: &str) -> anyhow::Result<serde_json::Value> {
        if let Some(storage) = &self.storage {
            return storage.model_details(name);
        }
        let models = self.device_models()?;
        let model = models
            .models
            .into_iter()
            .find(|e| e.definition.name == name)
            .ok_or_else(|| anyhow::anyhow!("unknown device model"))?;
        Ok(
            serde_json::json!({"history":[{"definition":model.definition,"revision":model.revision,"is_current":true}],"usage":[],"usage_available":false,"history_available":false,"deleted":false}),
        )
    }
    pub fn save_device_model(
        &self,
        name: &str,
        request: crate::device_models::Save,
    ) -> anyhow::Result<crate::device_models::Entry> {
        if let Some(store) = &self.storage {
            return crate::device_models::database_save(store, name, request);
        }
        lock(self.project_store()?).save_device_model(name, request)
    }
    pub fn restore_builtin_models(&self) -> anyhow::Result<crate::device_models::Document> {
        let storage = self
            .storage
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("preset visibility editing requires PostgreSQL"))?;
        storage.restore_builtin_models()?;
        self.device_models()
    }
    pub fn delete_device_model(
        &self,
        name: &str,
        request: crate::device_models::Delete,
    ) -> anyhow::Result<()> {
        if let Some(store) = &self.storage {
            return store.delete(name, &request.revision);
        }
        lock(self.project_store()?).delete_device_model(name, request)
    }
    pub fn programs(&self, key: &str) -> anyhow::Result<crate::programs::Document> {
        lock(self.project_store()?).programs(key)
    }
    pub fn save_programs(
        &self,
        key: &str,
        request: crate::programs::Save,
    ) -> anyhow::Result<crate::programs::Document> {
        lock(self.project_store()?).save_programs(key, request)
    }
    pub fn variant_programs(
        &self,
        key: &str,
        id: &str,
    ) -> anyhow::Result<crate::programs::Document> {
        lock(self.project_store()?).variant_programs(key, id)
    }
    pub fn save_variant_programs(
        &self,
        key: &str,
        id: &str,
        request: crate::programs::Save,
    ) -> anyhow::Result<crate::programs::Document> {
        lock(self.project_store()?).save_variant_programs(key, id, request)
    }
    pub fn workspace(&self) -> anyhow::Result<crate::project::Workspace> {
        let mut workspace = lock(self.project_store()?).workspace()?;
        let loaded = lock(&self.loaded_scene);
        workspace.loaded_scene = loaded.0.clone();
        workspace.loaded_revision = loaded.1.clone();
        Ok(workspace)
    }
    pub fn scene_document(&self, key: &str) -> anyhow::Result<crate::project::SceneDocument> {
        lock(self.project_store()?).document(key)
    }
    pub fn save_scene(
        &self,
        key: &str,
        request: crate::project::Save,
    ) -> anyhow::Result<crate::project::SceneDocument> {
        lock(self.project_store()?).save(key, request)
    }
    pub fn validate_scene(
        &self,
        key: &str,
        document: crate::project::Document,
    ) -> anyhow::Result<()> {
        lock(self.project_store()?)
            .validate(key, &document)
            .map(|_| ())
    }
    /// Editing a named project does not change the service's running project.
    pub(crate) fn in_project<T>(
        &self,
        id: &str,
        f: impl FnOnce(&crate::project::ProjectStore) -> anyhow::Result<T>,
    ) -> anyhow::Result<T> {
        let store = lock(self.project_store()?);
        if store.id() == id {
            f(&store)
        } else {
            let sibling = store.sibling_project(id)?;
            drop(store);
            f(&sibling)
        }
    }

    fn configure_scene(
        &self,
        config: LoadedPlatform,
        key: String,
        revision: String,
        state: &mut State,
    ) -> anyhow::Result<()> {
        let catalog = crate::catalog::Catalog::from_config(&config);
        let receivers = config
            .robots
            .iter()
            .flat_map(|r| {
                r.definition
                    .hardware
                    .iter()
                    .flat_map(|h| h.remotes.iter())
                    .map(|remote| (r.instance.id.clone(), remote.name.clone()))
            })
            .collect();
        lock(&self.runtime).configure(config)?;
        *lock(&self.catalog) = catalog;
        *lock(&self.receivers) = receivers;
        *lock(&self.loaded_scene) = (key, revision);
        state.leases.clear();
        Ok(())
    }

    /// Only declarative scene data crosses from the browser. Templates,
    /// program commands, Webots paths and devices must all resolve locally.
    pub(crate) fn prepare_desktop(
        &self,
        project: &str,
        key: &str,
        revision: &str,
        document: &crate::project::Document,
    ) -> anyhow::Result<()> {
        let mut state = lock(&self.state);
        ensure!(
            !state.busy && !state.closing && !state.unavailable,
            "runtime is busy or unavailable"
        );
        ensure!(
            matches!(
                self.status().scene.phase,
                arena_core::ScenePhase::Configured | arena_core::ScenePhase::Stopped
            ),
            "stop the scene before starting another"
        );
        let mut store = lock(self.project_store()?);
        let next = (store.id() != project)
            .then(|| store.sibling_project(project))
            .transpose()?;
        let config = next.as_ref().unwrap_or(&store).validate(key, document)?;
        ensure!(config.platform.webots.is_some(), "本机没有配置 Webots");
        self.configure_scene(config, key.into(), revision.into(), &mut state)?;
        lock(&self.runtime).use_local_assets_only();
        if let Some(next) = next {
            *store = next;
        }
        Ok(())
    }

    pub(crate) fn active_catalog(&self) -> crate::catalog::Catalog {
        lock(&self.catalog).clone()
    }

    pub fn select_project(&self, id: &str) -> anyhow::Result<()> {
        let mut state = lock(&self.state);
        ensure!(
            !state.busy && !state.closing && !state.unavailable,
            "runtime is busy or unavailable"
        );
        ensure!(
            matches!(
                self.status().scene.phase,
                arena_core::ScenePhase::Configured | arena_core::ScenePhase::Stopped
            ),
            "stop the scene before switching projects"
        );
        let mut store = lock(self.project_store()?);
        let next = store.sibling_project(id)?;
        let initial = next.initial("");
        let document = next.document(&initial.0)?;
        let config = next.validate(&document.key, &document.document)?;
        self.configure_scene(config, document.key, document.revision, &mut state)?;
        *store = next;
        Ok(())
    }

    pub fn load_scene(&self, key: &str) -> anyhow::Result<()> {
        self.load_scene_revision(key, None)
    }
    pub fn load_scene_revision(&self, key: &str, expected: Option<&str>) -> anyhow::Result<()> {
        let mut state = lock(&self.state);
        ensure!(
            !state.busy && !state.closing && !state.unavailable,
            "runtime is busy or unavailable"
        );
        let status = self.status();
        ensure!(
            matches!(
                status.scene.phase,
                arena_core::ScenePhase::Configured | arena_core::ScenePhase::Stopped
            ),
            "stop the scene before loading a saved configuration"
        );
        let store = lock(self.project_store()?);
        let document = store.document(key)?;
        ensure!(
            expected.is_none_or(|expected| expected == document.revision),
            "revision conflict: saved scene changed before loading"
        );
        let config = store.validate(key, &document.document)?;
        self.configure_scene(config, key.into(), document.revision, &mut state)
    }

    pub fn navigation(&self, robot: &str) -> crate::navigation::View {
        crate::navigation::view(&self.navigation_root, &self.status(), robot)
    }
    pub fn navigation_mission(
        &self,
        robot: &str,
        request: crate::route_mission::Request,
    ) -> anyhow::Result<crate::route_mission::Mission> {
        let state = lock(&self.state);
        ensure!(
            !state.busy && !state.closing && !state.unavailable,
            "runtime is busy or unavailable"
        );
        crate::route_mission::set(&self.navigation_root, &self.status(), robot, request)
    }

    pub fn status(&self) -> RuntimeStatus {
        lock(&self.shared).status.clone()
    }

    pub fn operation(&self, id: &str) -> Result<Operation, OperationError> {
        lock(&self.state)
            .records
            .get(id)
            .cloned()
            .ok_or(OperationError::UnknownOperation)
    }

    fn record(&self, state: &mut State) -> Operation {
        let id = format!(
            "{}-{:020}",
            self.generation,
            self.next.fetch_add(1, Ordering::Relaxed)
        );
        let operation = Operation {
            id: id.clone(),
            state: OperationState::Queued,
            message: None,
        };
        if state.records.len() >= 256
            && let Some(oldest) = state.records.keys().next().cloned()
        {
            state.records.remove(&oldest);
        }
        state.records.insert(id.clone(), operation.clone());
        operation
    }

    /// A stop during Webots initialization must not wait for device timeout.
    /// Its operation finishes only when the owner has released the scene.
    pub fn request_stop(&self) -> Result<Operation, OperationError> {
        let mut state = lock(&self.state);
        if let Some(startup) = &state.startup {
            if let Some(id) = &startup.stop {
                return Ok(state.records[id].clone());
            }
            let operation = self.record(&mut state);
            let startup = state.startup.as_mut().unwrap();
            startup.stop = Some(operation.id.clone());
            startup.cancel.store(true, Ordering::Release);
            return Ok(operation);
        }
        drop(state);
        self.submit(Command::Stop)
    }

    /// Requires an active Tokio runtime. Admission is serialized, not queued.
    pub fn submit(&self, command: Command) -> Result<Operation, OperationError> {
        let executor =
            tokio::runtime::Handle::try_current().map_err(|_| OperationError::NoExecutor)?;
        if let Command::Program { robot, program, .. } = &command
            && !self
                .status()
                .scene
                .robots
                .iter()
                .any(|r| r.instance_id == *robot && r.program_ids.contains(program))
        {
            return Err(OperationError::UnknownProgram);
        }
        let mut state = lock(&self.state);
        if state.closing {
            return Err(OperationError::Closing);
        }
        if state.unavailable {
            return Err(OperationError::Unavailable);
        }
        if state.busy {
            return Err(OperationError::Busy);
        }
        let operation = self.record(&mut state);
        let id = operation.id.clone();
        let cancel = if matches!(command, Command::Start) {
            let startup = Startup::default();
            let cancel = startup.cancel.clone();
            state.startup = Some(startup);
            Some(cancel)
        } else {
            None
        };
        state.leases.clear();
        state.busy = true;
        drop(state);
        let service = self.clone();
        let scene_id = self.status().scene.id;
        let (robot_id, program_id) = match &command {
            Command::Program { robot, program, .. } => (robot.as_str(), program.as_str()),
            _ => ("", ""),
        };
        let span = tracing::info_span!("operation", operation_id = %id, scene_id = %scene_id,
            service_generation = %self.generation, action = command.action(), robot_id, program_id);
        tracing::info!(parent: &span, "operation accepted");
        executor.spawn_blocking(move || {
            let _entered = span.enter();
            let started = std::time::Instant::now();
            lock(&service.state).records.get_mut(&id).unwrap().state = OperationState::Running;
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let mut runtime = lock(&service.runtime);
                runtime.set_operation_context(Some(id.clone()));
                let result = match command {
                    Command::Start => {
                        let prepared=(|| -> anyhow::Result<_> {
                            lock(service.project_store()?).apply_programs(&runtime.configuration())
                        })();
                        prepared.and_then(|config| {
                            runtime.configure(config.clone())?;
                            *lock(&service.catalog)=crate::catalog::Catalog::from_config(&config);
                            runtime.start_cancellable(cancel.as_deref().unwrap())
                        })
                    },
                    Command::Stop => {
                        runtime.stop();
                        Ok(())
                    }
                    Command::Program {
                        robot,
                        program,
                        action,
                    } => runtime.program(&robot, &program, action.as_str()),
                };
                runtime.set_operation_context(None);
                result
            }));
            let (result, panicked) = match result {
                Ok(result) => (result, false),
                Err(_) => {
                    // A panic is not a recoverable operation error: reclaim resources and close admission.
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let mut runtime = lock(&service.runtime);
                        runtime.stop();
                        runtime.set_operation_context(None);
                    }));
                    (
                        Err(anyhow::anyhow!(
                            "lifecycle task panicked; runtime must be restarted"
                        )),
                        true,
                    )
                }
            };
            let mut message = result.err().map(|error| format!("{error:#}"));
            let mut state = lock(&service.state);
            if let Some(stop) = state.startup.take().and_then(|startup| startup.stop) {
                state.records.get_mut(&stop).unwrap().state = OperationState::Running;
                drop(state);
                let stopped = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| lock(&service.runtime).stop())).is_ok();
                state = lock(&service.state);
                state.unavailable |= !stopped;
                let record = state.records.get_mut(&stop).unwrap();
                if stopped {
                    record.state = OperationState::Completed;
                    message = Some("scene startup cancelled".into());
                } else {
                    record.state = OperationState::Failed;
                    record.message = Some("scene cleanup failed".into());
                }
            }
            if let Some(error) = &message {
                tracing::error!(%error, elapsed_ms = started.elapsed().as_millis() as u64, "operation failed");
            } else {
                tracing::info!(
                    elapsed_ms = started.elapsed().as_millis() as u64,
                    "operation completed"
                );
            }
            let record = state.records.get_mut(&id).unwrap();
            record.state = if message.is_none() {
                OperationState::Completed
            } else {
                OperationState::Failed
            };
            record.message = message;
            state.unavailable |= panicked;
            state.busy = false;
        });
        Ok(operation)
    }

    pub fn can_frames(
        &self,
        robot: &str,
        generation: &str,
        cursor: u64,
    ) -> anyhow::Result<arena_robot_runtime::can_monitor::Batch> {
        let path = lock(&self.shared)
            .can_monitor(robot, generation)
            .context("isolated CAN monitor not active")?;
        let frames = arena_robot_runtime::can_monitor::read_batch(&path, cursor)?;
        ensure!(
            lock(&self.shared).can_monitor(robot, generation).is_some(),
            "simulation changed during capture"
        );
        Ok(frames)
    }

    fn fresh_arm_diagnostics(&self, robot: &str) -> anyhow::Result<serde_json::Value> {
        // Snapshot the path under the status lock; filesystem/JSON work never
        // contends for the runtime control admission lock.
        let path = lock(&self.shared)
            .electromagnet_diagnostics
            .get(robot)
            .cloned();
        let Some(path) = path else {
            return Ok(serde_json::json!({}));
        };
        let Ok(bytes) = std::fs::read(path) else {
            return Ok(serde_json::json!({}));
        };
        let diagnostic: serde_json::Value = serde_json::from_slice(&bytes)?;
        let stamp = diagnostic["sample_monotonic_ns"].as_u64().unwrap_or(0);
        let now = link::now_ns();
        if now < stamp || now - stamp > 250_000_000 {
            return Ok(serde_json::json!({}));
        }
        Ok(diagnostic)
    }

    pub fn arm_positions(&self, robot: &str) -> anyhow::Result<serde_json::Value> {
        let sample = self.fresh_arm_diagnostics(robot)?;
        let mut positions = serde_json::Map::new();
        for side in ["left", "right"] {
            for joint in ["base", "shoulder", "elbow", "wrist"] {
                let name = format!("arm_{side}_{joint}");
                if let Some(position) = sample["joints"][&name]["position_rad"].as_f64() {
                    if let Some(velocity) = sample["joints"][&name]["velocity_rad_s"].as_f64() {
                        positions.insert(
                            format!("{name}_velocity_rad_s"),
                            serde_json::json!(velocity),
                        );
                    }
                    positions.insert(name, serde_json::json!(position));
                }
            }
        }
        let both = ["arm_left_magnet", "arm_right_magnet"].iter().all(|&name| {
            let magnet = &sample["electromagnets"][name];
            magnet["attached"] == true && magnet["powered"] == true
        });
        positions.insert("both_attached".into(), serde_json::json!(both));
        Ok(serde_json::Value::Object(positions))
    }

    pub fn electromagnets(&self, robot: &str) -> anyhow::Result<serde_json::Value> {
        let diagnostic = self.fresh_arm_diagnostics(robot)?;
        Ok(diagnostic["electromagnets"]
            .as_object()
            .cloned()
            .map(serde_json::Value::Object)
            .unwrap_or_else(|| serde_json::json!({})))
    }

    pub fn remote(
        &self,
        robot: &str,
        receiver: &str,
        request: RemoteRequest,
    ) -> anyhow::Result<RemoteReply> {
        let key = (robot.to_owned(), receiver.to_owned());
        ensure!(
            lock(&self.receivers).contains(&key),
            "unknown remote receiver"
        );
        let mut state = self
            .state
            .try_lock()
            .map_err(|_| anyhow::anyhow!("runtime is busy"))?;
        ensure!(
            !state.busy && !state.closing && !state.unavailable,
            "runtime is busy or unavailable"
        );
        let status = self.status();
        ensure!(
            status.scene.robots.iter().any(|r| r.instance_id == robot
                && r.phase == RobotPhase::Running
                && r.devices_ready),
            "robot is not ready for input"
        );
        let now = link::now_ns();
        state.leases.retain(|_, lease| lease.deadline > now);
        let mut runtime = self
            .runtime
            .try_lock()
            .map_err(|_| anyhow::anyhow!("runtime is busy"))?;
        let mut issued = None;
        match request {
            RemoteRequest::Claim => {
                ensure!(
                    !state.leases.contains_key(&key),
                    "receiver already has an active lease"
                );
                let mut random = [0u8; 32];
                ensure!(
                    unsafe { libc::getrandom(random.as_mut_ptr().cast(), random.len(), 0) }
                        == random.len() as isize,
                    "generate input lease"
                );
                let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
                // Clear an expired owner's cached frame before granting the new owner.
                runtime.remote(robot, receiver.into(), None, 0)?;
                state.leases.insert(
                    key,
                    Lease {
                        token: token.clone(),
                        deadline: now + 500_000_000,
                        sequence: 0,
                    },
                );
                issued = Some(token);
            }
            RemoteRequest::Send {
                lease,
                sequence,
                values,
            } => {
                link::control_pad(&values)?;
                let owner = state
                    .leases
                    .get_mut(&key)
                    .context("remote lease expired or revoked")?;
                ensure!(owner.token == lease, "invalid remote lease");
                ensure!(sequence > owner.sequence, "remote sequence must increase");
                runtime.remote(robot, receiver.into(), Some(values), now + 100_000_000)?;
                owner.sequence = sequence;
                owner.deadline = now + 500_000_000;
            }
            RemoteRequest::Release { lease } => {
                let owner = state
                    .leases
                    .get(&key)
                    .context("remote lease expired or revoked")?;
                ensure!(owner.token == lease, "invalid remote lease");
                runtime.remote(robot, receiver.into(), None, 0)?;
                state.leases.remove(&key);
            }
        }
        Ok(RemoteReply {
            lease: issued,
            lease_timeout_ms: 500,
            frame_timeout_ms: 100,
        })
    }

    pub fn begin_shutdown(&self) {
        let mut state = lock(&self.state);
        state.closing = true;
        if let Some(startup) = &state.startup {
            startup.cancel.store(true, Ordering::Release);
        }
    }

    pub async fn shutdown(&self) -> anyhow::Result<()> {
        self.begin_shutdown();
        // Wait for the admitted task to publish its terminal result before final cleanup.
        while lock(&self.state).busy {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let runtime = self.runtime.clone();
        let span = tracing::info_span!("shutdown", service_generation = %self.generation);
        tokio::task::spawn_blocking(move || {
            let _entered = span.enter();
            lock(&runtime).stop();
            tracing::info!("runtime stopped");
        })
        .await
        .map_err(|error| anyhow::anyhow!("shutdown task failed: {error}"))
    }
}

//! Linux robot environments and process supervision, independent of Webots and competition.
mod can_feedback;
pub mod can_monitor;
mod contacts;
mod devices;
mod images;
mod process_owner;
pub mod protocol;
pub mod scheduling;
mod sensors;
mod visual_batches;
pub mod worker;
mod world;

mod initial_pose;
use anyhow::{Context, Result, bail, ensure};
use arena_config::LoadedPlatform;
use arena_core::{ProgramPhase, RobotPhase, RuntimeStatus, ScenePhase};
use protocol::{Action, Bootstrap, Event, LogContext, Request};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Write},
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub struct Shared {
    can_monitors: BTreeMap<String, PathBuf>,
    pub electromagnet_diagnostics: BTreeMap<String, PathBuf>,
    pub status: RuntimeStatus,
    generation: String,
}
impl Shared {
    pub fn can_monitor(&self, robot: &str, generation: &str) -> Option<PathBuf> {
        if self.generation != generation
            || !self.status.scene.robots.iter().any(|r| {
                r.instance_id == robot
                    && r.environment_running
                    && r.isolation
                        .as_ref()
                        .is_some_and(|i| i.generation == generation)
            })
        {
            return None;
        }
        self.can_monitors.get(robot).cloned()
    }
}
pub type SharedStatus = Arc<Mutex<Shared>>;

#[derive(Debug, Clone)]
pub struct Options {
    pub worker_binary: PathBuf,
    pub state_directory: PathBuf,
    pub log_filter: String,
    pub log_json: bool,
}
impl Options {
    pub fn local() -> Result<Self> {
        Ok(Self {
            worker_binary: std::env::current_exe()?,
            log_filter: "info".into(),
            log_json: false,
            state_directory: std::env::temp_dir()
                .join(format!("gkd-arena-{}", unsafe { libc::geteuid() })),
        })
    }
}

pub struct SceneRuntime {
    config: LoadedPlatform,
    options: Options,
    pub shared: SharedStatus,
    workers: BTreeMap<String, Handle>,
    lock: Option<File>,
    operation_id: Option<String>,
    world: Option<world::World>,
    local_assets_only: bool,
}
impl SceneRuntime {
    pub fn new(config: LoadedPlatform, options: Options) -> Self {
        let mut status = config.status();
        status.capabilities.extend(
            [
                "isolated_program_execution",
                "program_lifecycle",
                "bounded_restart",
                "docker_image_execution",
            ]
            .map(String::from),
        );
        if config.platform.webots.is_some() {
            status.capabilities.push("webots_physics".into());
        }
        Self {
            config,
            options,
            shared: Arc::new(Mutex::new(Shared {
                status,
                can_monitors: BTreeMap::new(),
                electromagnet_diagnostics: BTreeMap::new(),
                generation: String::new(),
            })),
            workers: BTreeMap::new(),
            lock: None,
            operation_id: None,
            world: None,
            local_assets_only: false,
        }
    }

    /// A desktop world and its controller use local files and Unix sockets.
    pub fn use_local_assets_only(&mut self) {
        self.local_assets_only = true;
    }

    pub fn configuration(&self) -> LoadedPlatform {
        self.config.clone()
    }

    pub fn set_operation_context(&mut self, operation_id: Option<String>) {
        self.operation_id = operation_id;
    }

    /// Replace configuration only after all resources owned by this scene were stopped.
    pub fn configure(&mut self, config: LoadedPlatform) -> Result<()> {
        ensure!(
            self.lock.is_none() && self.workers.is_empty() && self.world.is_none(),
            "stop the scene before loading another configuration"
        );
        let mut shared = self
            .shared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut status = config.status();
        status
            .capabilities
            .extend(shared.status.capabilities.clone());
        status.capabilities.sort();
        status.capabilities.dedup();
        shared.status = status;
        self.config = config;
        Ok(())
    }

    pub fn start(&mut self) -> Result<()> {
        self.start_cancellable(&AtomicBool::new(false))
    }

    /// Only the owning lifecycle task releases the worker handles and Webots.
    pub fn start_cancellable(&mut self, cancel: &AtomicBool) -> Result<()> {
        ensure!(!cancel.load(Ordering::Acquire), "scene startup cancelled");
        ensure!(
            self.workers.is_empty() && self.lock.is_none(),
            "scene already has active environments; stop it before starting again"
        );
        ensure!(
            self.options.worker_binary.is_file(),
            "worker executable does not exist"
        );
        secure_directory(&self.options.state_directory)?;
        let scene_root = self.options.state_directory.join(&self.config.scene.id);
        secure_directory(&scene_root)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(scene_root.join("owner.lock"))?;
        ensure!(
            unsafe {
                libc::flock(
                    std::os::fd::AsRawFd::as_raw_fd(&lock),
                    libc::LOCK_EX | libc::LOCK_NB,
                )
            } == 0,
            "scene is already owned by another runtime"
        );
        self.lock = Some(lock);
        let generation = generation();
        let directory = scene_root.join(&generation);
        if let Err(error) = secure_directory(&directory) {
            self.lock = None;
            return Err(error);
        }
        tracing::info!(scene_id = %self.config.scene.id, generation = %generation, "scene environment preparation started");
        {
            let mut state = self.shared.lock().unwrap();
            state.generation = generation.clone();
            state.status.scene = self.config.status().scene;
            state.status.scene.phase = ScenePhase::Starting;
        }
        let result = self.start_inner(&directory, &generation, cancel);
        if let Err(error) = result {
            self.stop_workers();
            self.shared.lock().unwrap().status.scene.phase = ScenePhase::Failed;
            return Err(error);
        }
        let failed = self.shared.lock().unwrap().status.scene.phase == ScenePhase::Failed;
        if failed {
            self.stop_workers();
            bail!("scene failed during startup");
        }
        let mut state = self.shared.lock().unwrap();
        state.status.scene.phase = if self.world.is_some() {
            ScenePhase::Running
        } else {
            ScenePhase::SoftwareRunning
        };
        Ok(())
    }

    fn start_inner(
        &mut self,
        directory: &Path,
        generation: &str,
        cancel: &AtomicBool,
    ) -> Result<()> {
        if self.config.platform.webots.is_some() {
            self.world = Some(world::World::prepare(&self.config, directory)?);
            self.shared.lock().unwrap().electromagnet_diagnostics = self
                .world
                .as_ref()
                .unwrap()
                .links
                .iter()
                .filter(|(_, link)| !link.definition.electromagnets.is_empty())
                .map(|(name, link)| (name.clone(), link.diagnostic.clone()))
                .collect();
        }
        for robot in &self.config.robots {
            ensure!(!cancel.load(Ordering::Acquire), "scene startup cancelled");
            let policies = self
                .config
                .platform
                .scheduling
                .get(&robot.instance.id)
                .cloned()
                .unwrap_or_default();
            let robot_dir = directory.join(&robot.instance.id);
            secure_directory(&robot_dir)?;
            secure_directory(&robot_dir.join("work"))?;
            secure_directory(&robot_dir.join("logs"))?;
            if !robot.definition.can_buses.is_empty() {
                secure_directory(&robot_dir.join("observe"))?;
            }
            let bootstrap = Bootstrap {
                generation: generation.into(),
                context: LogContext {
                    operation_id: self.operation_id.clone(),
                    scene_id: self.config.scene.id.clone(),
                    robot_id: robot.instance.id.clone(),
                    generation: generation.into(),
                },
                host_namespaces: worker::namespaces()?,
                definition: robot.definition.clone(),
                device_link: self
                    .world
                    .as_ref()
                    .and_then(|w| w.links.get(&robot.instance.id))
                    .cloned(),
                scheduled_programs: policies.keys().cloned().collect(),
            };
            let handle = Handle::spawn(
                &self.options,
                &robot_dir,
                &bootstrap,
                &robot.instance.id,
                self.shared.clone(),
                policies,
            )?;
            if !robot.definition.can_buses.is_empty() {
                self.shared
                    .lock()
                    .unwrap()
                    .can_monitors
                    .insert(robot.instance.id.clone(), robot_dir.join("observe"));
            }
            self.workers.insert(robot.instance.id.clone(), handle);
        }
        ensure!(!cancel.load(Ordering::Acquire), "scene startup cancelled");
        if let Some(world) = &mut self.world {
            world.start(
                self.shared.clone(),
                generation.into(),
                self.local_assets_only,
            )?;
            let timeout = self
                .config
                .platform
                .webots
                .as_ref()
                .unwrap()
                .startup_timeout_ms;
            let deadline = std::time::Instant::now() + Duration::from_millis(timeout);
            loop {
                ensure!(!cancel.load(Ordering::Acquire), "scene startup cancelled");
                let state = self.shared.lock().unwrap();
                ensure!(
                    state.status.scene.phase != ScenePhase::Failed,
                    "Webots exited before ready"
                );
                let ready = state.status.scene.robots.iter().all(|r| r.devices_ready)
                    && world.contacts_ready();
                drop(state);
                if ready && world.initial_ready(&self.config)? {
                    break;
                }
                ensure!(
                    std::time::Instant::now() < deadline,
                    "physical devices did not become ready; inspect {}/webots/webots.log",
                    directory.display()
                );
                thread::sleep(Duration::from_millis(20));
            }
        }
        // All devices/environments must be prepared before any robot's business program is started.
        for handle in self.workers.values_mut() {
            ensure!(!cancel.load(Ordering::Acquire), "scene startup cancelled");
            handle.context.operation_id = self.operation_id.clone();
            handle.request(Action::StartAll)?;
        }
        Ok(())
    }

    pub fn program(&mut self, robot: &str, program: &str, action: &str) -> Result<()> {
        ensure!(
            self.config
                .robots
                .iter()
                .any(|r| r.instance.id == robot
                    && r.definition.programs.iter().any(|p| p.id == program)),
            "unknown robot or program"
        );
        let handle = self
            .workers
            .get_mut(robot)
            .context("robot environment is not running")?;
        let action = match action {
            "start" => Action::Start {
                program: program.into(),
            },
            "stop" => Action::Stop {
                program: program.into(),
            },
            "restart" => Action::Restart {
                program: program.into(),
            },
            _ => bail!("unknown program action"),
        };
        handle.context.operation_id = self.operation_id.clone();
        handle.request(action)
    }
    pub fn remote(
        &mut self,
        robot: &str,
        receiver: String,
        values: Option<[i32; 13]>,
        expires_ns: u64,
    ) -> Result<()> {
        let handle = self
            .workers
            .get_mut(robot)
            .context("robot environment is not running")?;
        handle.context.operation_id = None;
        handle.request(Action::Remote {
            receiver,
            values,
            expires_ns,
        })
    }

    fn stop_workers(&mut self) {
        self.shared.lock().unwrap().can_monitors.clear();
        self.shared
            .lock()
            .unwrap()
            .electromagnet_diagnostics
            .clear();
        if let Some(world) = &self.world {
            world.disable_all();
        }
        for handle in self.workers.values_mut() {
            handle.context.operation_id = self.operation_id.clone();
            handle.shutdown();
        }
        self.workers.clear();
        self.world.take();
        tracing::info!(scene_id = %self.config.scene.id, "scene environments reclaimed");
        self.lock = None;
    }

    pub fn stop(&mut self) {
        self.stop_workers();
        let mut state = self.shared.lock().unwrap();
        state.status.scene.phase = ScenePhase::Stopped;
        state.status.scene.physics_running = false;
        for robot in &mut state.status.scene.robots {
            robot.environment_running = false;
            robot.programs_running = false;
            robot.devices_ready = false;
            robot.phase = RobotPhase::Stopped;
            for program in &mut robot.programs {
                program.namespace_pid = None;
                program.scheduling = None;
                program.phase = ProgramPhase::Stopped;
            }
        }
    }
}
impl Drop for SceneRuntime {
    fn drop(&mut self) {
        self.stop_workers();
    }
}

pub fn generation() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn secure_directory(path: &Path) -> Result<()> {
    match std::fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error).with_context(|| format!("create {}", path.display())),
    }
    let metadata = std::fs::symlink_metadata(path)?;
    ensure!(
        metadata.is_dir()
            && metadata.uid() == unsafe { libc::geteuid() }
            && metadata.mode() & 0o077 == 0,
        "state directory must be a private owned directory, not a symlink: {}",
        path.display()
    );
    Ok(())
}

struct Handle {
    child: Child,
    _owner: process_owner::Owner,
    input: Option<ChildStdin>,
    replies: mpsc::Receiver<(u64, Option<String>)>,
    next: u64,
    timeout: Duration,
    expected_exit: Arc<AtomicBool>,
    context: LogContext,
    _scheduling: Option<scheduling::Server>,
}
impl Handle {
    fn spawn(
        options: &Options,
        directory: &Path,
        bootstrap: &Bootstrap,
        robot: &str,
        shared: SharedStatus,
        policies: BTreeMap<String, arena_config::ProgramScheduling>,
    ) -> Result<Self> {
        let scheduling = if policies.is_empty() {
            None
        } else {
            Some(scheduling::Server::new(policies)?)
        };
        let mut bootstrap = bootstrap.clone();
        bootstrap.definition.read_only_mounts.extend(
            bootstrap
                .definition
                .programs
                .iter()
                .flat_map(|p| p.files.clone()),
        );
        let mut images = Vec::new();
        for program in &mut bootstrap.definition.programs {
            if let arena_config::Execution::DockerImage { image } = &program.execution {
                ensure!(
                    !bootstrap.scheduled_programs.contains(&program.id),
                    "image programs do not support native realtime scheduling"
                );
                let prepared = images::prepare(image, &options.state_directory.join("images"))?;
                for target in ["/work", "/run", "/tmp", "/dev", "/proc"] {
                    images::mountpoint(&prepared.root, Path::new(target), false)?;
                }
                for mount in &bootstrap.definition.read_only_mounts {
                    images::mountpoint(&prepared.root, &mount.target, mount.source.is_file())?;
                }
                let mut environment = prepared.environment.environment;
                environment.remove("HOME");
                environment.remove("TMPDIR");
                environment.extend(program.environment.clone());
                program.environment = environment;
                images.push((program.id.clone(), prepared.root));
            }
        }
        // All programs of one instance receive the same domain; isolated robot networks remain authoritative.
        for program in &mut bootstrap.definition.programs {
            program
                .environment
                .entry("ARENA_ROBOT_ID".into())
                .or_insert_with(|| robot.into());
            program
                .environment
                .entry("ROS_DOMAIN_ID".into())
                .or_insert_with(|| "0".into());
        }
        if let Some(link) = &bootstrap.device_link {
            for program in &mut bootstrap.definition.programs {
                let cameras: BTreeMap<_, _> = link.definition.cameras.iter().filter(|c| program.interfaces.contains(&c.interface)).map(|c| (c.name.clone(), serde_json::json!({"frame_url":format!("{}/frame.jpg",c.base_url()),"stream_url":format!("{}/stream.mjpg",c.base_url()),"width":c.width,"height":c.height,"fps":c.fps,"format":"mjpeg"}))).collect();
                program
                    .environment
                    .insert("ARENA_CAMERAS".into(), serde_json::to_string(&cameras)?);
                let lidars:BTreeMap<_,_>=link.definition.lidars.iter().filter(|l|program.interfaces.contains(&l.interface)).map(|l|(l.name.clone(),serde_json::json!({"scan_url":l.url(),"model":"MID360","frame_id":"livox_frame","imu_frame_id":"lio_imu","max_point_rate":200000,"scan_hz":10,"sampling":"depth_grid_20ms","generation":link.generation}))).collect();
                program
                    .environment
                    .insert("ARENA_LIDARS".into(), serde_json::to_string(&lidars)?);
            }
        }
        let binary = options.worker_binary.canonicalize()?;
        // Opt-in deployment override for native navigation when the catalog
        // variant is assembled from a separate robot definition.
        if std::env::var("ARENA_NAVIGATION_CUDA").as_deref() == Ok("1") {
            for program in &mut bootstrap.definition.programs {
                if program.id == "navigation" {
                    program
                        .environment
                        .insert("ARENA_NVIDIA_GPU".into(), "1".into());
                    program
                        .environment
                        .insert("MPPI_ROLLOUT_BACKEND".into(), "cuda".into());
                    program.environment.insert(
                        "MPPI_CUDA_LIBRARY".into(),
                        "/opt/robot/GKD.RoboNav/tools/mppi_cuda_experiment/rollout.so".into(),
                    );
                }
            }
        }
        let mut command = Command::new("/usr/bin/bwrap");
        command
            .args([
                "--unshare-user",
                "--uid",
                "0",
                "--gid",
                "0",
                "--unshare-pid",
                "--unshare-net",
                "--unshare-ipc",
                "--unshare-uts",
                "--die-with-parent",
                "--new-session",
                "--cap-add",
                "CAP_NET_ADMIN",
                "--cap-add",
                "CAP_CHOWN",
                "--cap-add",
                "CAP_FOWNER",
                "--cap-add",
                "CAP_SYS_ADMIN",
                "--ro-bind",
                "/usr",
                "/usr",
                "--symlink",
                "usr/bin",
                "/bin",
                "--symlink",
                "usr/lib",
                "/lib",
                "--symlink",
                "usr/lib64",
                "/lib64",
                "--proc",
                "/proc",
                "--dev",
                "/dev",
                "--tmpfs",
                "/tmp",
                "--tmpfs",
                "/run",
                "--dir",
                "/opt/arena",
                "--dir",
                "/opt/robot",
            ])
            .arg("--ro-bind")
            .arg(&binary)
            .arg("/opt/arena/worker")
            .arg("--bind")
            .arg(directory.join("work"))
            .arg("/work")
            .arg("--bind")
            .arg(directory.join("logs"))
            .arg("/logs");
        if !bootstrap.definition.can_buses.is_empty() {
            command
                .arg("--bind")
                .arg(directory.join("observe"))
                .arg("/opt/arena/observe");
        }
        // Explicit per-program opt-in; expose only the CUDA device nodes needed
        // by NVIDIA compute, never the host's entire /dev tree.
        if bootstrap.definition.programs.iter().any(|program| {
            program
                .environment
                .get("ARENA_NVIDIA_GPU")
                .map(String::as_str)
                == Some("1")
        }) {
            for path in ["/opt/cuda", "/opt/intel", "/sys", "/proc/driver/nvidia"] {
                if Path::new(path).exists() {
                    command.args(["--ro-bind", path, path]);
                }
            }
            for path in [
                "/dev/nvidia0",
                "/dev/nvidiactl",
                "/dev/nvidia-uvm",
                "/dev/nvidia-uvm-tools",
            ] {
                if Path::new(path).exists() {
                    command.args(["--dev-bind", path, path]);
                }
            }
        }
        for (id, root) in images {
            command
                .arg("--ro-bind")
                .arg(root)
                .arg(format!("/opt/arena/images/{id}"));
        }
        for mount in &bootstrap.definition.read_only_mounts {
            let source = mount.source.canonicalize()?;
            ensure!(
                source != Path::new("/")
                    && !["/dev", "/proc", "/sys", "/run"]
                        .iter()
                        .any(|root| source.starts_with(root)),
                "host device/system paths cannot be mounted"
            );
            command.arg("--ro-bind").arg(source).arg(&mount.target);
        }
        if let Some(link) = &bootstrap.device_link {
            let directory = link.peer.parent().context("missing device directory")?;
            command.arg("--bind").arg(directory).arg(directory);
        }
        let stderr = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(directory.join("worker.stderr.log"))?;
        if let Some(server) = &scheduling {
            command
                .arg("--ro-bind")
                .arg(server.path())
                .arg("/opt/arena/scheduling.sock");
        }
        command
            .args([
                "--chdir",
                "/work",
                "--",
                "/opt/arena/worker",
                "--worker-mode",
            ])
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr)
            .process_group(0);
        command.env("ARENA_LOG_FILTER", &options.log_filter).env(
            "ARENA_LOG_FORMAT",
            if options.log_json { "json" } else { "text" },
        );
        let (mut child, owner) =
            process_owner::spawn(command).context("start isolated robot environment")?;
        if let Some(server) = &scheduling {
            server.set_root(child.id());
        }
        let mut input = child.stdin.take().unwrap();
        // A live Child handle is installed in a guard before writing the bootstrap.
        let stdout = child.stdout.take().unwrap();
        let (send, replies) = mpsc::channel();
        let expected_exit = Arc::new(AtomicBool::new(false));
        let expected = expected_exit.clone();
        let robot = robot.to_string();
        let generation = bootstrap.generation.clone();
        let reader_span =
            tracing::info_span!("robot_status", robot_id = %robot, generation = %generation);
        thread::spawn(move || {
            let _entered = reader_span.enter();
            for line in BufReader::new(stdout).lines() {
                let event = line
                    .ok()
                    .and_then(|line| serde_json::from_str::<Event>(&line).ok());
                match event {
                    Some(Event::Reply { id, error }) => {
                        if send.send((id, error)).is_err() {
                            break;
                        }
                    }
                    Some(Event::Snapshot { snapshot }) => {
                        let mut state = shared.lock().unwrap();
                        if state.generation != generation {
                            continue;
                        }
                        if let Some(robot) = state
                            .status
                            .scene
                            .robots
                            .iter_mut()
                            .find(|r| r.instance_id == robot)
                        {
                            robot.environment_running = snapshot.alive;
                            robot.phase = snapshot.phase;
                            robot.programs_running = snapshot
                                .programs
                                .iter()
                                .all(|p| p.phase == ProgramPhase::Running);
                            robot.programs = snapshot.programs;
                            robot.isolation = Some(snapshot.isolation);
                            robot.failure = snapshot.failure;
                            robot.devices_ready = snapshot.devices_ready;
                        }
                        if state
                            .status
                            .capabilities
                            .iter()
                            .any(|c| c == "webots_physics")
                        {
                            state.status.scene.physics_running = state.status.scene.phase
                                != ScenePhase::Failed
                                && state.status.scene.robots.iter().any(|r| r.devices_ready);
                        }
                    }
                    None => break,
                }
            }
            let mut state = shared.lock().unwrap();
            if state.generation == generation {
                if let Some(robot) = state
                    .status
                    .scene
                    .robots
                    .iter_mut()
                    .find(|r| r.instance_id == robot)
                {
                    robot.environment_running = false;
                    robot.programs_running = false;
                    robot.devices_ready = false;
                    for program in &mut robot.programs {
                        program.namespace_pid = None;
                        program.scheduling = None;
                        program.phase = ProgramPhase::Stopped;
                    }
                    if expected.load(Ordering::Acquire) {
                        robot.phase = RobotPhase::Stopped;
                    } else {
                        robot.phase = RobotPhase::Failed;
                        robot.failure = Some("robot supervisor exited unexpectedly".into());
                    }
                }
                state.status.scene.physics_running = state.status.scene.physics_running
                    && state.status.scene.robots.iter().any(|r| r.devices_ready);
            }
        });
        let timeout = Duration::from_secs(5)
            + Duration::from_millis(
                bootstrap
                    .definition
                    .programs
                    .iter()
                    .map(|p| p.startup_timeout_ms + 1000)
                    .sum(),
            );
        let mut handle = Self {
            child,
            _owner: owner,
            input: None,
            replies,
            next: 1,
            timeout,
            expected_exit,
            context: bootstrap.context.clone(),
            _scheduling: scheduling,
        };
        let result = serde_json::to_writer(&mut input, &bootstrap)
            .map_err(anyhow::Error::from)
            .and_then(|_| {
                input.write_all(b"\n")?;
                input.flush()?;
                Ok(())
            });
        handle.input = Some(input);
        result?;
        let error = handle
            .await_reply(0, Duration::from_secs(10))
            .with_context(|| {
                format!(
                    "prepare robot; inspect {}",
                    directory.join("worker.stderr.log").display()
                )
            })?;
        ensure!(
            error.is_none(),
            "worker bootstrap failed: {}",
            error.unwrap_or_default()
        );
        Ok(handle)
    }

    fn await_reply(&mut self, request: u64, timeout: Duration) -> Result<Option<String>> {
        let (id, error) = self
            .replies
            .recv_timeout(timeout)
            .context("robot supervisor did not reply")?;
        ensure!(id == request, "unexpected robot reply generation/order");
        Ok(error)
    }

    fn request(&mut self, action: Action) -> Result<()> {
        let id = self.next;
        self.next += 1;
        let input = self.input.as_mut().context("robot supervisor is closed")?;
        serde_json::to_writer(
            &mut *input,
            &Request {
                id,
                action,
                context: self.context.clone(),
            },
        )?;
        input.write_all(b"\n")?;
        input.flush()?;
        match self.await_reply(id, self.timeout) {
            Ok(None) => Ok(()),
            Ok(Some(error)) => bail!("{error}"),
            Err(error) => {
                // A timed-out protocol channel must never be reused for another generation/order.
                self.input.take();
                let _ = self.child.kill();
                let _ = self.child.wait();
                Err(error)
            }
        }
    }

    fn shutdown(&mut self) {
        self.expected_exit.store(true, Ordering::Release);
        if self.input.is_some() {
            let _ = self.request(Action::Shutdown);
            self.input.take();
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

//! Runs only inside the robot's verified namespaces. stdout is a control protocol.
use crate::protocol::{Action, Bootstrap, Event, Request, Snapshot};
use anyhow::{Context, Result, bail, ensure};
use arena_config::{Program, RestartPolicy};
use arena_core::{IsolationStatus, ProgramPhase, ProgramStatus, RobotPhase};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    io::{self, BufRead, Write},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{fs::symlink, process::CommandExt},
    },
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

pub fn namespaces() -> Result<BTreeMap<String, String>> {
    ["user", "net", "mnt", "pid"]
        .into_iter()
        .map(|key| {
            Ok((
                key.to_string(),
                std::fs::read_link(format!("/proc/self/ns/{key}"))?
                    .to_string_lossy()
                    .into_owned(),
            ))
        })
        .collect()
}

fn emit(event: Event) -> Result<()> {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &event)?;
    output.write_all(b"\n")?;
    output.flush()?;
    Ok(())
}

struct Entry {
    config: Program,
    child: Option<Child>,
    status: ProgramStatus,
    launches: u64,
}
struct Recovery {
    trigger: String,
    ids: BTreeSet<String>,
    due: Instant,
    critical: bool,
}
struct Worker {
    _sensors: Option<crate::sensors::Servers>,
    mounts: Vec<arena_config::ReadOnlyMount>,
    scheduled_programs: BTreeSet<String>,
    entries: BTreeMap<String, Entry>,
    order: Vec<String>,
    phase: RobotPhase,
    failure: Option<String>,
    isolation: IsolationStatus,
    pending: BTreeMap<String, Recovery>,
    _ptys: Vec<OwnedFd>,
    devices: Option<crate::devices::DeviceRelay>,
    remote: BTreeMap<String, ([i32; 13], u64)>,
}

impl Worker {
    fn prepare(bootstrap: Bootstrap) -> Result<Self> {
        let current = namespaces()?;
        for key in ["user", "net", "mnt", "pid"] {
            ensure!(
                bootstrap
                    .host_namespaces
                    .get(key)
                    .is_some_and(|host| Some(host) != current.get(key)),
                "refusing to run outside an isolated {key} namespace"
            );
        }
        checked_ip(&["link", "set", "lo", "up"])?;
        for bus in &bootstrap.definition.can_buses {
            checked_ip(&["link", "add", bus, "type", "vcan"])?;
            checked_ip(&["link", "set", bus, "up"])?;
        }
        let mut ptys = Vec::new();
        let mut serials = crate::devices::Serials::new();
        for name in &bootstrap.definition.serial_ports {
            let mut master = -1;
            let mut slave = -1;
            // Both descriptors belong to the newly mounted /dev/pts of this robot.
            let result = unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    std::ptr::null(),
                )
            };
            ensure!(
                result == 0,
                "create virtual serial port: {}",
                io::Error::last_os_error()
            );
            let master = unsafe { OwnedFd::from_raw_fd(master) };
            let slave_fd = unsafe { OwnedFd::from_raw_fd(slave) };
            ensure!(
                unsafe { libc::fchown(slave, 0, 0) } == 0,
                "set virtual serial owner: {}",
                io::Error::last_os_error()
            );
            ensure!(
                unsafe { libc::fchmod(slave, 0o600) } == 0,
                "set virtual serial permissions: {}",
                io::Error::last_os_error()
            );
            let mut termios = std::mem::MaybeUninit::<libc::termios>::uninit();
            ensure!(
                unsafe { libc::tcgetattr(slave, termios.as_mut_ptr()) } == 0,
                "read PTY attributes"
            );
            let mut termios = unsafe { termios.assume_init() };
            unsafe {
                libc::cfmakeraw(&mut termios);
            }
            ensure!(
                unsafe { libc::tcsetattr(slave, libc::TCSANOW, &termios) } == 0,
                "set PTY raw mode"
            );
            let mut buffer = [0i8; 256];
            ensure!(
                unsafe { libc::ttyname_r(slave, buffer.as_mut_ptr(), buffer.len()) } == 0,
                "resolve virtual serial port"
            );
            let target = unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) }.to_str()?;
            symlink(target, format!("/dev/{name}"))?;
            ensure!(
                unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } == 0,
                "set PTY nonblocking"
            );
            serials.insert(
                name.clone(),
                Arc::new(Mutex::new(crate::devices::SerialPort::new(
                    master.try_clone()?,
                ))),
            );
            ptys.push(master);
            drop(slave_fd); // Let the relay detect an unopened or disconnected consumer via POLLHUP.
        }
        // Capture is opened only when queried and only after all namespace
        // checks and local vcan setup above have succeeded.
        crate::can_monitor::start(bootstrap.definition.can_buses.clone());
        let sensors = bootstrap
            .device_link
            .as_ref()
            .map(crate::sensors::Servers::new);
        let devices = bootstrap
            .device_link
            .map(|link| crate::devices::DeviceRelay::new(link, serials))
            .transpose()?;
        let mut order = Vec::new();
        let mut entries = BTreeMap::new();
        for config in bootstrap.definition.programs {
            entries.insert(
                config.id.clone(),
                Entry {
                    status: ProgramStatus {
                        id: config.id.clone(),
                        phase: ProgramPhase::Stopped,
                        namespace_pid: None,
                        restart_count: 0,
                        last_exit_code: None,
                        error: None,
                        scheduling: None,
                    },
                    config,
                    child: None,
                    launches: 0,
                },
            );
        }
        while order.len() < entries.len() {
            let before = order.len();
            for (id, entry) in &entries {
                if !order.contains(id)
                    && entry
                        .config
                        .depends_on
                        .iter()
                        .all(|dep| order.contains(dep))
                {
                    order.push(id.clone());
                }
            }
            ensure!(order.len() > before, "invalid dependency graph");
        }
        Ok(Self {
            _sensors: sensors,
            mounts: bootstrap.definition.read_only_mounts,
            scheduled_programs: bootstrap.scheduled_programs,
            entries,
            order,
            phase: RobotPhase::Stopped,
            failure: None,
            pending: BTreeMap::new(),
            _ptys: ptys,
            devices,
            remote: BTreeMap::new(),
            isolation: IsolationStatus {
                generation: bootstrap.generation,
                namespaces: current,
                can_buses: bootstrap.definition.can_buses,
                serial_ports: bootstrap.definition.serial_ports,
            },
        })
    }

    fn publish(&self, alive: bool) -> Result<()> {
        emit(Event::Snapshot {
            snapshot: Snapshot {
                phase: self.phase.clone(),
                programs: self
                    .order
                    .iter()
                    .map(|id| self.entries[id].status.clone())
                    .collect(),
                isolation: self.isolation.clone(),
                failure: self.failure.clone(),
                alive,
                devices_ready: self.devices.as_ref().is_some_and(|d| d.fresh())
                    && self.phase != RobotPhase::Failed,
            },
        })
    }

    fn affected(&self, id: &str) -> Result<BTreeSet<String>> {
        ensure!(self.entries.contains_key(id), "unknown program {id}");
        let mut result = BTreeSet::from([id.to_string()]);
        loop {
            let before = result.len();
            for (name, entry) in &self.entries {
                if entry
                    .config
                    .depends_on
                    .iter()
                    .any(|dep| result.contains(dep))
                {
                    result.insert(name.clone());
                }
            }
            if before == result.len() {
                return Ok(result);
            }
        }
    }

    fn stop_ids(&mut self, ids: &BTreeSet<String>) {
        for id in self.order.iter().rev().filter(|id| ids.contains(*id)) {
            let entry = self.entries.get_mut(id).unwrap();
            if let Some(mut child) = entry.child.take() {
                terminate(&mut child);
                tracing::info!(program_id = %id, "program stopped");
            }
            entry.status.namespace_pid = None;
            entry.status.scheduling = None;
            if entry.status.phase != ProgramPhase::Failed {
                entry.status.phase = ProgramPhase::Stopped;
            }
        }
    }

    fn stop_all(&mut self) {
        self.remote.clear();
        if let Some(devices) = &self.devices {
            devices.disable();
        }
        self.pending.clear();
        self.stop_ids(&self.order.iter().cloned().collect());
        self.phase = RobotPhase::Stopped;
    }

    fn start_one(&mut self, id: &str) -> Result<()> {
        let result = self.start_one_inner(id);
        if let Err(error) = &result
            && let Some(entry) = self.entries.get_mut(id)
        {
            if let Some(mut child) = entry.child.take() {
                terminate(&mut child);
            }
            entry.status.namespace_pid = None;
            entry.status.scheduling = None;
            entry.status.phase = ProgramPhase::Failed;
            entry.status.error = Some(format!("{error:#}"));
        }
        result
    }

    fn start_one_inner(&mut self, id: &str) -> Result<()> {
        let span = tracing::info_span!("program_start", program_id = %id);
        let _entered = span.enter();
        let entry = self.entries.get(id).context("unknown program")?;
        if entry.child.is_some() {
            return Ok(());
        }
        for dependency in &entry.config.depends_on {
            ensure!(
                self.entries[dependency].status.phase == ProgramPhase::Running,
                "program {id}: dependency {dependency} is not running"
            );
        }
        let entry = self.entries.get_mut(id).unwrap();
        if let Some(path) = &entry.config.ready_file {
            match std::fs::remove_file(path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error).context("remove stale ready file"),
            }
        }
        entry.launches += 1;
        entry.status.scheduling = None;
        let scheduling_result = format!("/work/.arena-scheduling-{id}-{}.json", entry.launches);
        if self.scheduled_programs.contains(id) {
            match std::fs::remove_file(&scheduling_result) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error).context("remove stale scheduling result"),
            }
        }
        let log = |suffix: &str| -> Result<File> {
            Ok(OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(format!("/logs/{id}.{}.{suffix}.log", entry.launches))?)
        };
        // A nested PID namespace reclaims even descendants which detach from the process group.
        // It shares this robot's network and writable mounts, and drops all program capabilities.
        let mut command = Command::new("/usr/bin/bwrap");
        command.args(["--unshare-pid", "--die-with-parent"]);
        if matches!(
            entry.config.execution,
            arena_config::Execution::DockerImage { .. }
        ) {
            command.args([
                "--ro-bind",
                &format!("/opt/arena/images/{id}"),
                "/",
                "--bind",
                "/work",
                "/work",
                "--bind",
                "/run",
                "/run",
                "--tmpfs",
                "/tmp",
            ]);
            for mount in &self.mounts {
                command
                    .arg("--ro-bind")
                    .arg(&mount.target)
                    .arg(&mount.target);
            }
        } else {
            command.args(["--bind", "/", "/"]);
        }
        command.args([
            "--dev-bind",
            "/dev",
            "/dev",
            "--proc",
            "/proc",
            "--chdir",
            "/work",
            "--cap-drop",
            "ALL",
            "--",
        ]);
        if self.scheduled_programs.contains(id) {
            command.args([
                "/opt/arena/worker",
                "--scheduled-program",
                id,
                "--scheduling-result",
                &scheduling_result,
                "--",
            ]);
        }
        command
            .args(&entry.config.command)
            .current_dir("/work")
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", "/work")
            .env("TMPDIR", "/tmp")
            .envs(&entry.config.environment)
            .stdin(Stdio::null())
            .stdout(log("stdout")?)
            .stderr(log("stderr")?)
            .process_group(0);
        let child = command
            .spawn()
            .with_context(|| format!("spawn program {id}"))?;
        entry.status.namespace_pid = Some(child.id());
        entry.status.phase = ProgramPhase::Starting;
        entry.status.error = None;
        entry.status.last_exit_code = None;
        entry.child = Some(child);
        let started = Instant::now();
        loop {
            if let Some(devices) = &self.devices {
                ensure!(
                    devices.link_failure().is_none(),
                    "physical device link failed during program startup"
                );
                devices.warn_if_stale();
            }
            // Readiness waiting must not postpone detection of an already-running critical failure.
            for (other_id, other) in &mut self.entries {
                if other_id != id
                    && other.config.critical
                    && let Some(child) = &mut other.child
                    && child.try_wait()?.is_some()
                {
                    bail!("critical program {other_id} exited while starting {id}");
                }
            }
            let entry = self.entries.get_mut(id).unwrap();
            let scheduling_ready = if self.scheduled_programs.contains(id) {
                entry.status.scheduling =
                    crate::scheduling::read_result(std::path::Path::new(&scheduling_result))?;
                entry.status.scheduling.is_some()
            } else {
                true
            };
            if let Some(status) = entry.child.as_mut().unwrap().try_wait()? {
                entry.child = None;
                entry.status.namespace_pid = None;
                entry.status.scheduling = None;
                entry.status.last_exit_code = status.code();
                entry.status.phase = ProgramPhase::Failed;
                entry.status.error = Some(format!("exited during startup: {status}"));
                bail!("program {id}: exited during startup: {status}");
            }
            let ready = entry
                .config
                .ready_file
                .as_ref()
                .is_none_or(|path| path.is_file());
            if ready && scheduling_ready && started.elapsed() >= Duration::from_millis(75) {
                entry.status.phase = ProgramPhase::Running;
                tracing::info!(namespace_pid = ?entry.status.namespace_pid, restart_count = entry.status.restart_count, "program started");
                return Ok(());
            }
            if started.elapsed() >= Duration::from_millis(entry.config.startup_timeout_ms) {
                if let Some(mut child) = entry.child.take() {
                    terminate(&mut child);
                }
                entry.status.namespace_pid = None;
                entry.status.scheduling = None;
                entry.status.phase = ProgramPhase::Failed;
                entry.status.error = Some("startup readiness timeout".into());
                bail!("program {id}: startup readiness timeout");
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn start_ids(&mut self, ids: &BTreeSet<String>) -> Result<()> {
        if let Some(devices) = &self.devices {
            devices.enable()?;
        }
        for id in self.order.clone() {
            if ids.contains(&id) {
                self.start_one(&id)?;
            }
        }
        self.phase = RobotPhase::Running;
        self.failure = None;
        Ok(())
    }

    fn action(&mut self, action: &Action) -> Result<()> {
        match action {
            Action::Remote {
                receiver,
                values,
                expires_ns,
            } => {
                let devices = self
                    .devices
                    .as_ref()
                    .context("robot has no simulated input devices")?;
                if let Some(values) = values {
                    let now = arena_devices::link::now_ns();
                    ensure!(
                        *expires_ns > now && *expires_ns - now <= 100_000_000,
                        "remote input expired"
                    );
                    ensure!(
                        self.phase == RobotPhase::Running,
                        "robot software is not running"
                    );
                    devices.remote(receiver, values, *expires_ns)?;
                    self.remote.insert(receiver.clone(), (*values, *expires_ns));
                } else {
                    self.remote.remove(receiver);
                }
            }
            Action::StopAll | Action::Shutdown => self.stop_all(),
            Action::StartAll => {
                self.pending.clear();
                for entry in self.entries.values_mut() {
                    entry.status.restart_count = 0;
                }
                if let Err(error) = self.start_ids(&self.order.iter().cloned().collect()) {
                    self.stop_all();
                    self.phase = RobotPhase::Safe;
                    self.failure = Some(format!("{error:#}"));
                    return Err(error);
                }
            }
            Action::Start { program } => {
                let critical = self
                    .entries
                    .get(program)
                    .context("unknown program")?
                    .config
                    .critical;
                if critical {
                    return self.action(&Action::StartAll);
                }
                ensure!(
                    self.entries
                        .values()
                        .filter(|entry| entry.config.critical)
                        .all(|entry| entry.status.phase == ProgramPhase::Running),
                    "robot is safe; start a critical program to restore the software stack first"
                );
                let entry = self.entries.get_mut(program).context("unknown program")?;
                entry.status.restart_count = 0;
                self.pending.remove(program);
                self.start_one(program)?;
                self.phase = RobotPhase::Running;
                self.failure = None;
            }
            Action::Stop { program } | Action::Restart { program } => {
                let critical = self
                    .entries
                    .get(program)
                    .context("unknown program")?
                    .config
                    .critical;
                let affected = if critical {
                    self.order.iter().cloned().collect()
                } else {
                    self.affected(program)?
                };
                self.pending
                    .retain(|_, pending| pending.ids.is_disjoint(&affected));
                let mut resume: BTreeSet<String> = affected
                    .iter()
                    .filter(|id| self.entries[*id].child.is_some())
                    .cloned()
                    .collect();
                resume.insert(program.clone());
                if critical {
                    self.remote.clear();
                    if let Some(devices) = &self.devices {
                        devices.disable();
                    }
                    self.phase = RobotPhase::Safe;
                }
                self.stop_ids(&affected);
                if matches!(action, Action::Restart { .. }) {
                    if !critical {
                        ensure!(
                            self.entries
                                .values()
                                .filter(|entry| entry.config.critical)
                                .all(|entry| entry.status.phase == ProgramPhase::Running),
                            "robot is safe; restart a critical program first"
                        );
                    }
                    for id in &resume {
                        self.entries.get_mut(id).unwrap().status.restart_count = 0;
                    }
                    if let Err(error) = self.start_ids(&resume) {
                        if critical {
                            self.stop_all();
                        } else {
                            self.stop_ids(&resume);
                        }
                        self.phase = if critical {
                            RobotPhase::Safe
                        } else {
                            RobotPhase::Running
                        };
                        self.failure = Some(format!("{error:#}"));
                        return Err(error);
                    }
                }
            }
        }
        Ok(())
    }

    fn schedule(&mut self, trigger: String, ids: BTreeSet<String>, critical: bool) {
        let entry = self.entries.get_mut(&trigger).unwrap();
        if let RestartPolicy::OnFailure {
            max_retries,
            backoff_ms,
        } = entry.config.restart
            && entry.status.restart_count < max_retries
        {
            entry.status.phase = ProgramPhase::Backoff;
            tracing::info!(program_id = %trigger, next_restart = entry.status.restart_count + 1, backoff_ms, "program recovery scheduled");
            self.pending.insert(
                trigger.clone(),
                Recovery {
                    trigger,
                    ids,
                    critical,
                    due: Instant::now() + Duration::from_millis(backoff_ms),
                },
            );
        }
    }

    fn tick(&mut self) -> Result<()> {
        let now = arena_devices::link::now_ns();
        self.remote.retain(|_, (_, expires)| *expires > now);
        if let Some(devices) = &self.devices {
            for (receiver, (values, expires)) in &self.remote {
                if devices.fresh() {
                    devices.remote(receiver, values, *expires)?;
                }
            }
        }
        if matches!(self.phase, RobotPhase::Running | RobotPhase::Starting)
            && let Some(devices) = &self.devices
        {
            devices.warn_if_stale();
        }
        if matches!(self.phase, RobotPhase::Running | RobotPhase::Starting)
            && let Some(reason) = self.devices.as_ref().and_then(|d| d.link_failure())
        {
            self.stop_all();
            self.phase = RobotPhase::Failed;
            self.failure = Some(format!("physical device link failed: {reason}"));
            tracing::error!(reason = ?self.failure, "robot device feedback lost; local programs stopped");
            return Ok(());
        }
        let active: BTreeSet<String> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.child.is_some())
            .map(|(id, _)| id.clone())
            .collect();
        let mut exited = Vec::new();
        for (id, entry) in &mut self.entries {
            if let Some(child) = &mut entry.child
                && let Some(status) = child.try_wait()?
            {
                entry.child = None;
                entry.status.namespace_pid = None;
                entry.status.scheduling = None;
                entry.status.last_exit_code = status.code();
                entry.status.phase = if status.success() {
                    ProgramPhase::Exited
                } else {
                    ProgramPhase::Failed
                };
                entry.status.error = Some(format!("program exited: {status}"));
                tracing::warn!(program_id = %id, exit_code = ?status.code(), critical = entry.config.critical, "program exited");
                exited.push((id.clone(), status.success(), entry.config.critical));
            }
        }
        if let Some((id, success, _)) = exited.iter().find(|(_, _, critical)| *critical) {
            self.remote.clear();
            if let Some(devices) = &self.devices {
                devices.disable();
            }
            self.pending.clear();
            self.stop_ids(&self.order.iter().cloned().collect());
            self.phase = RobotPhase::Safe;
            self.failure = Some(format!("critical program {id} exited"));
            if !success {
                self.schedule(id.clone(), active, true);
            }
        } else {
            for (id, success, _) in exited {
                let affected = self.affected(&id)?;
                let resume = affected.intersection(&active).cloned().collect();
                self.stop_ids(
                    &affected
                        .difference(&BTreeSet::from([id.clone()]))
                        .cloned()
                        .collect(),
                );
                if !success {
                    self.schedule(id, resume, false);
                }
            }
        }
        let due: Vec<String> = self
            .pending
            .iter()
            .filter(|(_, pending)| pending.due <= Instant::now())
            .map(|(id, _)| id.clone())
            .collect();
        for id in due {
            let pending = self.pending.remove(&id).unwrap();
            self.entries
                .get_mut(&pending.trigger)
                .unwrap()
                .status
                .restart_count += 1;
            if let Err(error) = self.start_ids(&pending.ids) {
                if pending.critical {
                    self.remote.clear();
                    if let Some(devices) = &self.devices {
                        devices.disable();
                    }
                }
                self.stop_ids(&pending.ids);
                if pending.critical {
                    self.phase = RobotPhase::Safe;
                    self.failure = Some(format!("{error:#}"));
                }
                self.schedule(pending.trigger, pending.ids, pending.critical);
            }
        }
        Ok(())
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop_all();
    }
}

fn checked_ip(args: &[&str]) -> Result<()> {
    let result = Command::new("/usr/bin/ip").args(args).output()?;
    ensure!(
        result.status.success(),
        "virtual network setup failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    Ok(())
}

fn terminate(child: &mut Child) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }
    // Only signal the process group belonging to this still-owned Child handle.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGTERM);
    }
    let deadline = Instant::now() + Duration::from_millis(500);
    while Instant::now() < deadline {
        if child.try_wait().ok().flatten().is_some() {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn run() -> Result<()> {
    let mut input = io::BufReader::new(io::stdin());
    let mut line = String::new();
    input.read_line(&mut line)?;
    let bootstrap: Bootstrap = serde_json::from_str(&line).context("read worker bootstrap")?;
    let context = bootstrap.context.clone();
    let span = tracing::info_span!("robot_worker", scene_id = %context.scene_id, robot_id = %context.robot_id, generation = %bootstrap.generation);
    let _entered = span.enter();
    let mut worker = {
        let span = tracing::info_span!(
            "environment_prepare",
            operation_id = context.operation_id.as_deref().unwrap_or("")
        );
        let _entered = span.enter();
        let worker = Worker::prepare(bootstrap)?;
        tracing::info!("robot environment ready");
        worker
    };
    worker.publish(true)?;
    emit(Event::Reply { id: 0, error: None })?;
    let (send, receive) = mpsc::sync_channel(16);
    thread::spawn(move || {
        for line in input.lines() {
            let request = line
                .map_err(anyhow::Error::from)
                .and_then(|line| serde_json::from_str::<Request>(&line).map_err(Into::into));
            if send.send(Some(request)).is_err() {
                return;
            }
        }
        let _ = send.send(None);
    });
    loop {
        match receive.recv_timeout(Duration::from_millis(25)) {
            Ok(Some(Ok(request))) => {
                let request_span = tracing::info_span!(
                    "worker_operation",
                    operation_id = request.context.operation_id.as_deref().unwrap_or(""),
                    request_id = request.id
                );
                let _entered = request_span.enter();
                let input = matches!(request.action, Action::Remote { .. });
                if input {
                    tracing::debug!("worker input started");
                } else {
                    tracing::info!("worker operation started");
                }
                let result = worker.action(&request.action);
                // The parent records the terminal operation error; the Worker does not duplicate it.
                if result.is_ok() {
                    if input {
                        tracing::debug!("worker input completed");
                    } else {
                        tracing::info!("worker operation completed");
                    }
                }
                let shutdown = matches!(request.action, Action::Shutdown);
                worker.publish(!shutdown)?;
                emit(Event::Reply {
                    id: request.id,
                    error: result.err().map(|error| format!("{error:#}")),
                })?;
                if shutdown {
                    return Ok(());
                }
            }
            Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                worker.stop_all();
                worker.publish(false)?;
                return Ok(());
            }
            Ok(Some(Err(error))) => return Err(error),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        worker.tick()?;
        worker.publish(true)?;
    }
}

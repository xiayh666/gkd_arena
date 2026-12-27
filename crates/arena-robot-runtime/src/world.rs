//! One owned Webots world per scene. This is explicitly Webots-specific orchestration.
use crate::{SharedStatus, secure_directory};
use anyhow::{Context, Result, ensure};
use arena_config::{LoadedPlatform, WebotsSettings, transform};
use arena_core::{RobotPhase, ScenePhase};
use arena_devices::link::ControllerConfig;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    os::unix::{
        fs::{OpenOptionsExt, symlink},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

pub struct World {
    pub links: BTreeMap<String, ControllerConfig>,
    observed: BTreeSet<String>,
    directory: PathBuf,
    settings: WebotsSettings,
    child: Arc<Mutex<Option<Child>>>,
    stopping: Arc<AtomicBool>,
    monitor: Option<thread::JoinHandle<()>>,
    contacts: bool,
    owner: Option<crate::process_owner::Owner>,
}
impl World {
    pub fn prepare(config: &LoadedPlatform, directory: &Path) -> Result<Self> {
        // The native world writer and its pose readback support yaw only.
        // Reject at launch, never while saving or loading a browser scene.
        ensure!(
            config.robots.iter().all(|r| {
                let p = &r.instance;
                transform::is_identity(p.roll_rad, p.pitch_rad, p.scale)
            }) && config
                .scene
                .objects
                .iter()
                .all(|p| { transform::is_identity(p.roll_rad, p.pitch_rad, p.scale) }),
            "Webots 不支持此场景的横滚、俯仰或缩放，请使用浏览器仿真。"
        );
        let settings = config
            .platform
            .webots
            .clone()
            .context("Webots settings missing")?;
        let mut world = Self {
            links: BTreeMap::new(),
            observed: BTreeSet::new(),
            directory: directory.join("webots"),
            settings,
            child: Arc::new(Mutex::new(None)),
            stopping: Arc::new(AtomicBool::new(false)),
            monitor: None,
            contacts: false,
            owner: None,
        };
        secure_directory(&world.directory)?;
        let worlds = world.directory.join("worlds");
        secure_directory(&worlds)?;
        let controllers = world.directory.join("controllers");
        secure_directory(&controllers)?;
        let controller = controllers.join("arena-webots");
        secure_directory(&controller)?;
        symlink(&world.settings.controller, controller.join("arena-webots"))?;
        let source = config.scene.world.as_ref().context("scene world missing")?;
        // Preserve the imported world's project-relative asset locations without rewriting geometry.
        let source_worlds = source.parent().context("world directory missing")?;
        let source_project = source_worlds
            .parent()
            .context("Webots project directory missing")?;
        for entry in std::fs::read_dir(source_project)? {
            let entry = entry?;
            let target = world.directory.join(entry.file_name());
            if !target.exists() && entry.file_name() != "plugins" {
                symlink(entry.path(), target)?;
            }
        }
        let source_plugins = source_project.join("plugins");
        if source_plugins.is_dir() {
            let plugins = world.directory.join("plugins");
            secure_directory(&plugins)?;
            for entry in std::fs::read_dir(source_plugins)? {
                let entry = entry?;
                let target = plugins.join(entry.file_name());
                if entry.file_name() == "physics" && entry.path().is_dir() {
                    secure_directory(&target)?;
                    for plugin in std::fs::read_dir(entry.path())? {
                        let plugin = plugin?;
                        ensure!(
                            plugin.file_name() != "arena_contacts",
                            "imported project uses reserved arena_contacts plugin name"
                        );
                        symlink(plugin.path(), target.join(plugin.file_name()))?;
                    }
                } else {
                    symlink(entry.path(), target)?;
                }
            }
        }
        for entry in std::fs::read_dir(source_worlds)? {
            let entry = entry?;
            if entry.file_name() != "arena.wbt" {
                symlink(entry.path(), worlds.join(entry.file_name()))?;
            }
        }
        let mut text = std::fs::read_to_string(source)?;
        ensure!(text.starts_with("#VRML_SIM"), "world is not a Webots world");
        world.contacts = crate::contacts::prepare(config, &world.directory, &mut text)?;
        let mut prototypes = BTreeMap::new();
        let mut nodes = String::new();
        for robot in &config.robots {
            let prototype = std::fs::read_to_string(&robot.prototype)?;
            let prototype_name = prototype
                .lines()
                .map(str::trim)
                .find_map(|line| line.strip_prefix("PROTO "))
                .and_then(|line| line.split_whitespace().next())
                .context("missing PROTO declaration")?;
            ensure!(
                !prototype_name.is_empty()
                    && prototype_name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_'),
                "invalid PROTO name"
            );
            for field in [
                "translation",
                "rotation",
                "name",
                "controller",
                "controllerArgs",
            ] {
                ensure!(
                    prototype.lines().any(|line| {
                        let parts: Vec<_> = line.split_whitespace().collect();
                        parts.len() >= 3 && parts[0] == "field" && parts[2] == field
                    }),
                    "robot PROTO must expose {field}"
                );
            }
            if let Some(previous) =
                prototypes.insert(prototype_name.to_owned(), robot.prototype.clone())
            {
                ensure!(
                    previous == robot.prototype,
                    "different PROTO files use the same name"
                );
            }
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let link_dir = std::env::temp_dir().join(format!(
                "arena-link-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            ensure!(!link_dir.exists(), "device directory already exists");
            secure_directory(&link_dir)?;
            let mut generation = [0u8; 16];
            ensure!(
                unsafe { libc::getrandom(generation.as_mut_ptr().cast(), generation.len(), 0) }
                    == generation.len() as isize,
                "generate device run identity"
            );
            let hardware = robot
                .definition
                .hardware
                .clone()
                .context("physics robot lacks hardware")?;
            let devices = arena_devices::Devices::with_registry(
                hardware.devices.clone(),
                &hardware.registry()?,
            )?;
            let mut can_command_ids = devices.can_command_ids();
            for magnet in &hardware.electromagnets {
                ensure!(
                    robot.definition.can_buses.contains(&magnet.bus),
                    "unknown electromagnet bus"
                );
                ensure!(
                    !devices
                        .can_command_ids()
                        .get(&magnet.bus)
                        .is_some_and(|ids| ids.contains(&magnet.command_id)),
                    "electromagnet conflicts with motor CAN command"
                );
                can_command_ids
                    .entry(magnet.bus.clone())
                    .or_default()
                    .insert(magnet.command_id);
            }
            let link = ControllerConfig {
                robot_id: robot.instance.id.clone(),
                generation,
                can_command_ids,
                definition: hardware,
                buses: robot.definition.can_buses.clone(),
                serial_ports: robot.definition.serial_ports.clone(),
                socket: link_dir.join("controller.sock"),
                peer: link_dir.join("gateway.sock"),
                diagnostic: link_dir.join("physical.json"),
                enabled_file: link_dir.join("enabled"),
                fault_file: link_dir.join("fault"),
                max_joint_torque_nm: 30.,
                diagnostic_position_device: robot
                    .definition
                    .model
                    .diagnostic_position_device
                    .clone(),
            };
            world.links.insert(robot.instance.id.clone(), link.clone());
            let settings_path = link_dir.join("controller.json");
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&settings_path)?;
            serde_json::to_writer(&mut file, &link)?;
            let supervisor = if prototype.lines().any(|line| {
                line.split_whitespace()
                    .take(3)
                    .eq(["field", "SFBool", "supervisor"])
            }) {
                world.observed.insert(robot.instance.id.clone());
                " supervisor TRUE\n"
            } else {
                ""
            };
            let [x, y, z] = robot.instance.translation_m;
            nodes.push_str(&format!("\nDEF {} {prototype_name} {{\n translation {x} {y} {z}\n rotation 0 0 1 {}\n name {}\n controller \"arena-webots\"\n controllerArgs [ {} ]\n{supervisor}}}\n",
                crate::contacts::instance_def(&robot.instance.id), robot.instance.yaw_rad, serde_json::to_string(&robot.instance.id)?, serde_json::to_string(&settings_path.to_string_lossy())?));
        }
        let omit_visuals = world.settings.headless
            && config.robots.len() == 1
            && std::env::var_os("ARENA_WEBOTS_OMIT_VISUALS").as_deref()
                == Some(std::ffi::OsStr::new("1"))
            && crate::visual_batches::sensor_free(&text);
        let mut declarations = String::new();
        let mut paths = BTreeSet::new();
        for path in prototypes.values() {
            if paths.insert(path) {
                let path = crate::visual_batches::prepare(
                    path,
                    &world
                        .directory
                        .join("visuals")
                        .join(paths.len().to_string()),
                    omit_visuals,
                )?;
                declarations.push_str(&format!(
                    "EXTERNPROTO {}\n",
                    serde_json::to_string(&path.to_string_lossy())?
                ));
            }
        }
        let first_line = text.find('\n').context("invalid world header")?;
        text.insert_str(first_line + 1, &declarations);
        text.push_str(&nodes);
        for object in &config.scene.objects {
            text.push_str(&object.webots_node());
        }
        std::fs::write(worlds.join("arena.wbt"), text)?;
        Ok(world)
    }
    pub fn start(
        &mut self,
        shared: SharedStatus,
        generation: String,
        local_assets_only: bool,
    ) -> Result<()> {
        let mut command = Command::new("/usr/bin/bwrap");
        if local_assets_only {
            // Do not block desktop startup on external asset downloads.
            command.arg("--unshare-net");
        }
        command
            .args(["--unshare-user", "--uid"])
            .arg(unsafe { libc::geteuid() }.to_string())
            .arg("--gid")
            .arg(unsafe { libc::getegid() }.to_string())
            .args([
                "--unshare-pid",
                "--die-with-parent",
                "--new-session",
                "--bind",
                "/",
                "/",
                "--proc",
                "/proc",
                "--dev-bind",
                "/dev",
                "/dev",
                "--cap-drop",
                "ALL",
                "--",
            ]);
        if self.settings.headless {
            command.args(["/usr/bin/xvfb-run", "--auto-servernum"]);
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        drop(listener);
        command
            .arg(&self.settings.executable)
            .args(["--batch", "--mode=realtime", "--stdout", "--stderr"])
            .arg(format!("--port={port}"));
        if self.settings.headless {
            command.args(["--no-rendering", "--minimize"]);
        }
        let stderr = File::create(self.directory.join("webots.log"))?;
        command
            .arg(self.directory.join("worlds/arena.wbt"))
            .stdin(Stdio::null())
            .stdout(stderr.try_clone()?)
            .stderr(stderr)
            .env_clear()
            .env("PATH", "/usr/local/bin:/usr/bin:/bin")
            .env("LANG", "C.UTF-8")
            .env("HOME", &self.directory)
            .env("USER", "arena")
            .env("XDG_CONFIG_HOME", self.directory.join("config"))
            .env("XDG_CACHE_HOME", self.directory.join("cache"))
            .process_group(0);
        for name in ["DISPLAY", "XAUTHORITY", "WEBOTS_HOME", "LD_LIBRARY_PATH"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        let (child, owner) =
            crate::process_owner::spawn(command).context("start owned Webots world")?;
        *self.child.lock().unwrap() = Some(child);
        self.owner = Some(owner);
        let (child, stop, links) = (
            self.child.clone(),
            self.stopping.clone(),
            self.links.clone(),
        );
        self.monitor = Some(thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                let exited = child
                    .lock()
                    .unwrap()
                    .as_mut()
                    .is_none_or(|c| c.try_wait().ok().flatten().is_some());
                if exited {
                    for link in links.values() {
                        let _ = std::fs::remove_file(&link.enabled_file);
                        let _ = std::fs::write(&link.fault_file, b"Webots exited");
                    }
                    let mut state = shared.lock().unwrap();
                    if state.generation == generation {
                        state.status.scene.phase = ScenePhase::Failed;
                        state.status.scene.physics_running = false;
                        for robot in &mut state.status.scene.robots {
                            robot.devices_ready = false;
                            robot.phase = RobotPhase::Failed;
                            robot.failure = Some("Webots world exited".into());
                        }
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        }));
        Ok(())
    }
    pub fn initial_ready(&self, config: &LoadedPlatform) -> Result<bool> {
        let mut ready = true;
        for robot in &config.robots {
            if !self.observed.contains(&robot.instance.id) {
                continue;
            }
            let path = self
                .links
                .get(&robot.instance.id)
                .context("missing robot link")?
                .diagnostic
                .with_extension("initial.json");
            let matched = crate::initial_pose::matches(&robot.instance, &path)?;
            ensure!(
                matched != Some(false),
                "Webots initial pose differs from scene for {}",
                robot.instance.id
            );
            ready &= matched == Some(true);
        }
        Ok(ready)
    }
    pub fn contacts_ready(&self) -> bool {
        !self.contacts
            || std::fs::read(
                self.directory
                    .join("plugins/physics/arena_contacts/status.json"),
            )
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .is_some_and(|status| status["ready"] == true)
    }
    pub fn disable_all(&self) {
        for link in self.links.values() {
            let _ = std::fs::remove_file(&link.enabled_file);
        }
    }
}
impl Drop for World {
    fn drop(&mut self) {
        self.disable_all();
        self.stopping.store(true, Ordering::Release);
        if let Some(thread) = self.monitor.take() {
            let _ = thread.join();
        }
        if let Some(mut child) = self.child.lock().unwrap().take()
            && child.try_wait().ok().flatten().is_none()
        {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGTERM);
            }
            let end = std::time::Instant::now() + Duration::from_secs(3);
            while child.try_wait().ok().flatten().is_none() && std::time::Instant::now() < end {
                thread::sleep(Duration::from_millis(10));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        for link in self.links.values() {
            if let Some(path) = link.socket.parent() {
                let _ = std::fs::remove_dir_all(path);
            }
        }
        // These meshes are regenerated for each run, including failed preparation.
        // Keep diagnostics, but release the large derivatives after Webots exits.
        let visuals = self.directory.join("visuals");
        if let Err(error) = std::fs::remove_dir_all(&visuals)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(path = %visuals.display(), %error, "remove generated Webots visuals");
        }
    }
}
